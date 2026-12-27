import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { INVITE_MS, MAX_SESSIONS, SESSION_IDLE_MS, SESSIONS_FILE, Sessions } from "./sessions";

describe("sessions", () => {
  let dir: string;
  let now: number;
  const clock = (): number => now;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hilo-sessions-"));
    now = 1_000_000;
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function claimOne(sessions: Sessions): string {
    const token = sessions.claim(sessions.startCode());
    if (token === undefined) {
      throw new Error("claim failed");
    }
    return token;
  }

  it("ends a session after 7 days without use, and keeps a used one alive", () => {
    const sessions = new Sessions({ dir, now: clock });
    const idle = claimOne(sessions);
    const busy = claimOne(sessions);
    for (let day = 1; day <= 8; day += 1) {
      now += 24 * 60 * 60 * 1000;
      expect(sessions.verify(busy)).toBeDefined();
    }
    expect(sessions.verify(idle)).toBeUndefined();
    // Gone from the file too, not only from memory.
    expect(readFileSync(join(dir, SESSIONS_FILE), "utf8")).not.toContain(idle.split(".")[0]);
    now += SESSION_IDLE_MS + 1;
    expect(new Sessions({ dir, now: clock }).verify(busy)).toBeUndefined();
  });

  it("keeps at most 20 sessions, ending the least recently used", () => {
    const sessions = new Sessions({ dir, now: clock });
    const tokens: string[] = [];
    for (let i = 0; i < MAX_SESSIONS + 1; i += 1) {
      now += 1;
      tokens.push(claimOne(sessions));
    }
    expect(sessions.count()).toBe(MAX_SESSIONS);
    expect(sessions.verify(tokens[0] ?? "")).toBeUndefined();
    expect(sessions.verify(tokens.at(-1) ?? "")).toBeDefined();
  });

  it("expires invitations after two minutes", () => {
    const sessions = new Sessions({ dir, now: clock });
    const [parent = ""] = claimOne(sessions).split(".");
    const code = sessions.invite(parent);
    now += INVITE_MS + 1;
    expect(sessions.claim(code)).toBeUndefined();
    // The printed code does not expire while the runner runs.
    expect(sessions.claim(sessions.startCode())).toBeDefined();
  });

  it("ends the sessions a session invited, at any depth, when it ends", () => {
    const sessions = new Sessions({ dir, now: clock });
    const root = claimOne(sessions);
    const other = claimOne(sessions);
    const [rootId = ""] = root.split(".");
    const child = sessions.claim(sessions.invite(rootId)) ?? "";
    const grandchild = sessions.claim(sessions.invite(child.split(".")[0] ?? "")) ?? "";
    expect(sessions.verify(grandchild)).toBeDefined();
    sessions.forget(rootId);
    expect([root, child, grandchild].map((token) => sessions.verify(token))).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
    expect(sessions.verify(other)).toBeDefined();
    // Remembered across restarts.
    const reopened = new Sessions({ dir, now: clock });
    expect(reopened.count()).toBe(1);
  });

  it("an invite never pushes another session out; the printed link may", () => {
    const sessions = new Sessions({ dir, now: clock });
    const tokens: string[] = [];
    for (let i = 0; i < MAX_SESSIONS; i += 1) {
      now += 1;
      tokens.push(claimOne(sessions));
    }
    const [id = ""] = (tokens.at(-1) ?? "").split(".");
    expect(sessions.claim(sessions.invite(id))).toBeUndefined();
    expect(sessions.verify(tokens[0] ?? "")).toBeDefined();
  });

  it("ends every other session and unused invite, keeping the one that asked", () => {
    const sessions = new Sessions({ dir, now: clock });
    const mine = claimOne(sessions);
    const theirs = claimOne(sessions);
    const [theirId = ""] = theirs.split(".");
    const pending = sessions.invite(theirId);
    expect(sessions.endOthers(mine.split(".")[0] ?? "")).toBe(1);
    expect(sessions.verify(theirs)).toBeUndefined();
    expect(sessions.claim(pending)).toBeUndefined();
    expect(sessions.verify(mine)).toBeDefined();
  });

  it("drops a damaged sessions file, which ends every session", () => {
    const token = claimOne(new Sessions({ dir, now: clock }));
    writeFileSync(join(dir, SESSIONS_FILE), "{ not json");
    const reopened = new Sessions({ dir, now: clock });
    expect(reopened.verify(token)).toBeUndefined();
    expect(reopened.count()).toBe(0);
  });

  it("refuses a token whose id is known but whose secret is not", () => {
    const sessions = new Sessions({ dir, now: clock });
    const [id = ""] = claimOne(sessions).split(".");
    expect(sessions.verify(`${id}.${"0".repeat(64)}`)).toBeUndefined();
    expect(sessions.prove("0".repeat(32), "0f".repeat(32))).toBeUndefined();
    expect(sessions.prove(id, "0f".repeat(32))).toMatch(/^[0-9a-f]{64}$/);
  });
});
