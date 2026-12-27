import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { privateToUser } from "../data-dir";

export const SESSIONS_FILE = "sessions.json";
/** The long-lived token of earlier versions. Deleted on start (ADR-0018). */
export const LEGACY_TOKEN_FILE = "runner.token";
/** Domain separation for the runner's proof, so it can never double as anything else. */
export const PROOF_CONTEXT = "hilo-runner-proof:";

export const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
export const INVITE_MS = 2 * 60 * 1000;
export const MAX_SESSIONS = 20;
/** Last-use times are written at most this often, not on every request. */
const TOUCH_WRITE_MS = 60 * 60 * 1000;

const CODE = /^[0-9a-f]{64}$/;
const TOKEN = /^([0-9a-f]{32})\.([0-9a-f]{64})$/;

const Stored = z.object({
  version: z.literal(1),
  sessions: z.array(
    z.object({
      id: z.string().regex(/^[0-9a-f]{32}$/),
      hash: z.string().regex(/^[0-9a-f]{64}$/),
      created: z.number(),
      lastUsed: z.number(),
      /** The session whose invite created this one: it ends with it. */
      parent: z
        .string()
        .regex(/^[0-9a-f]{32}$/)
        .optional(),
    }),
  ),
});
type StoredSession = z.infer<typeof Stored>["sessions"][number];

function sha256(text: string): Buffer {
  return createHash("sha256").update(text).digest();
}

function sameHash(a: Buffer, hex: string): boolean {
  const b = Buffer.from(hex, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface SessionsOptions {
  readonly dir: string;
  readonly now?: () => number;
}

/**
 * One-time startup codes and the per-tab sessions they are exchanged for (ADR-0018). Codes live in
 * memory only. Sessions are stored as SHA-256 hashes, so `sessions.json` holds nothing that can be
 * sent back to the runner.
 */
export class Sessions {
  readonly #path: string;
  readonly #now: () => number;
  readonly #listeners = new Set<(code: string) => void>();
  /** SHA-256 of each live code → its expiry (Infinity for the printed one) and its inviter. */
  readonly #codes = new Map<string, { expires: number; parent: string | undefined }>();
  #startCode = "";
  #sessions: StoredSession[];

  constructor(options: SessionsOptions) {
    this.#path = join(options.dir, SESSIONS_FILE);
    this.#now = options.now ?? Date.now;
    const legacy = join(options.dir, LEGACY_TOKEN_FILE);
    if (existsSync(legacy)) {
      rmSync(legacy);
    }
    this.#sessions = this.#load();
    this.#newStartCode();
  }

  /** Called with each new startup code, i.e. after the current one is used. */
  onNewCode(listener: (code: string) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The current unused startup code, for the printed link. */
  startCode(): string {
    return this.#startCode;
  }

  /**
   * Exchanges a live code for a new session token. A code works once. When all sessions are taken,
   * the printed link ends the least recently used one; an invite gets nothing, so a session can
   * never push the user's other tabs out.
   */
  claim(code: string): string | undefined {
    if (!CODE.test(code)) {
      return undefined;
    }
    const key = sha256(code).toString("hex");
    const found = this.#codes.get(key);
    this.#codes.delete(key);
    if (found === undefined || found.expires <= this.#now()) {
      return undefined;
    }
    if (found.parent !== undefined) {
      if (this.#find(found.parent) === undefined || this.#live().length >= MAX_SESSIONS) {
        return undefined;
      }
    }
    const token = this.#create(found.parent);
    if (code === this.#startCode) {
      this.#newStartCode();
    }
    return token;
  }

  /**
   * A one-time code for another tab, valid for 2 minutes. Only a session may ask, and the session it
   * creates ends when `parent` ends.
   */
  invite(parent: string): string {
    this.#sweepCodes();
    const code = randomBytes(32).toString("hex");
    this.#codes.set(sha256(code).toString("hex"), { expires: this.#now() + INVITE_MS, parent });
    return code;
  }

  /** The session's id if the token is live; refreshes its last use. */
  verify(token: string): string | undefined {
    const match = TOKEN.exec(token);
    const session = this.#find(match?.[1]);
    if (session === undefined || !sameHash(sha256(token), session.hash)) {
      return undefined;
    }
    const now = this.#now();
    if (now - session.lastUsed > TOUCH_WRITE_MS) {
      session.lastUsed = now;
      this.#save();
    }
    return session.id;
  }

  /** Ends one session (a tab's "Disconnect"), and every session it invited, at any depth. */
  forget(id: string): void {
    const ended = new Set([id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const session of this.#sessions) {
        if (session.parent !== undefined && ended.has(session.parent) && !ended.has(session.id)) {
          ended.add(session.id);
          grew = true;
        }
      }
    }
    this.#sessions = this.#sessions.filter((session) => !ended.has(session.id));
    this.#save();
  }

  /** Ends every session but `keep`, and any unused invite. Returns how many ended. */
  endOthers(keep: string): number {
    const before = this.#sessions.length;
    this.#sessions = this.#sessions.filter((session) => session.id === keep);
    for (const [key, code] of this.#codes) {
      if (code.parent !== undefined) {
        this.#codes.delete(key);
      }
    }
    this.#save();
    return before - this.#sessions.length;
  }

  /**
   * Proves this runner knows the session without revealing it: HMAC-SHA256 of the editor's nonce,
   * keyed with the SHA-256 of the session token (all the runner stores). Undefined if the session
   * is unknown or has ended.
   */
  prove(id: string, nonce: string): string | undefined {
    const session = this.#find(id);
    return session === undefined
      ? undefined
      : createHmac("sha256", Buffer.from(session.hash, "hex"))
          .update(`${PROOF_CONTEXT}${nonce}`)
          .digest("hex");
  }

  /** How many sessions are live (for status and tests). */
  count(): number {
    return this.#live().length;
  }

  #find(id: string | undefined): StoredSession | undefined {
    return id === undefined ? undefined : this.#live().find((session) => session.id === id);
  }

  #live(): StoredSession[] {
    const now = this.#now();
    const live = this.#sessions.filter((session) => now - session.lastUsed <= SESSION_IDLE_MS);
    if (live.length !== this.#sessions.length) {
      this.#sessions = live;
      this.#save();
    }
    return this.#sessions;
  }

  #create(parent: string | undefined): string {
    const id = randomBytes(16).toString("hex");
    const token = `${id}.${randomBytes(32).toString("hex")}`;
    const now = this.#now();
    const kept = this.#live()
      .toSorted((a, b) => b.lastUsed - a.lastUsed)
      .slice(0, MAX_SESSIONS - 1);
    this.#sessions = [
      ...kept,
      {
        id,
        hash: sha256(token).toString("hex"),
        created: now,
        lastUsed: now,
        ...(parent === undefined ? {} : { parent }),
      },
    ];
    this.#save();
    return token;
  }

  #newStartCode(): void {
    this.#sweepCodes();
    if (this.#startCode !== "") {
      this.#codes.delete(sha256(this.#startCode).toString("hex"));
    }
    this.#startCode = randomBytes(32).toString("hex");
    this.#codes.set(sha256(this.#startCode).toString("hex"), {
      expires: Number.POSITIVE_INFINITY,
      parent: undefined,
    });
    for (const listener of this.#listeners) {
      listener(this.#startCode);
    }
  }

  #sweepCodes(): void {
    const now = this.#now();
    for (const [key, { expires }] of this.#codes) {
      if (expires <= now) {
        this.#codes.delete(key);
      }
    }
  }

  /** A file another user owns, or that does not parse, is dropped: all sessions end. */
  #load(): StoredSession[] {
    if (!existsSync(this.#path)) {
      return [];
    }
    try {
      if (privateToUser(this.#path)) {
        return Stored.parse(JSON.parse(readFileSync(this.#path, "utf8"))).sessions;
      }
    } catch {
      // Damaged: start over below.
    }
    rmSync(this.#path, { force: true });
    return [];
  }

  #save(): void {
    const temporary = `${this.#path}.${randomBytes(6).toString("hex")}.tmp`;
    const body = JSON.stringify({ version: 1, sessions: this.#sessions }, null, 2);
    writeFileSync(temporary, `${body}\n`, { mode: 0o600 });
    renameSync(temporary, this.#path);
  }
}
