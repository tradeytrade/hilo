import { randomBytes } from "node:crypto";
import type { Sessions } from "./sessions";

export { PROOF_CONTEXT } from "./sessions";

const TICKET_MS = 30_000;

export type Refusal = { readonly status: 401 | 403; readonly message: string } | undefined;

/** Decides who may talk to the runner. See ADR-0007 and SECURITY.md. */
export class RunnerAuth {
  readonly #tickets = new Map<string, number>();
  #origins: () => readonly string[] = () => [];
  #hosts: () => readonly string[] = () => [];

  constructor(
    readonly sessions: Sessions,
    private readonly now: () => number = Date.now,
  ) {}

  /** Allowed origins and hosts depend on the port the server actually got. */
  bind(origins: () => readonly string[], hosts: () => readonly string[]): void {
    this.#origins = origins;
    this.#hosts = hosts;
  }

  /** Blocks DNS rebinding: the browser must have addressed this machine by a loopback name. */
  checkHost(host: string | undefined): Refusal {
    return host !== undefined && this.#hosts().includes(host.toLowerCase())
      ? undefined
      : { status: 403, message: "Unknown host. Open the editor through 127.0.0.1 or localhost." };
  }

  /** Blocks other websites. Requests without an Origin (non-browser clients) still need the token. */
  checkOrigin(origin: string | undefined): Refusal {
    return origin === undefined || this.#origins().includes(origin)
      ? undefined
      : { status: 403, message: "This website may not use the runner." };
  }

  /** The session id behind a request, or undefined. */
  sessionOf(authorization: string | undefined): string | undefined {
    const match = /^Bearer (\S{1,200})$/.exec(authorization ?? "");
    return match?.[1] === undefined ? undefined : this.sessions.verify(match[1]);
  }

  checkSession(authorization: string | undefined): Refusal {
    return this.sessionOf(authorization) !== undefined
      ? undefined
      : {
          status: 401,
          message:
            "This tab has no runner session, or it has ended. Open the newest link the runner printed.",
        };
  }

  /** A single-use, short-lived ticket for the WebSocket, which cannot send an Authorization header. */
  issueTicket(): string {
    const now = this.now();
    for (const [ticket, expires] of this.#tickets) {
      if (expires <= now) {
        this.#tickets.delete(ticket);
      }
    }
    const ticket = randomBytes(24).toString("hex");
    this.#tickets.set(ticket, now + TICKET_MS);
    return ticket;
  }

  redeemTicket(ticket: string | undefined): Refusal {
    const expires = ticket === undefined ? undefined : this.#tickets.get(ticket);
    if (ticket !== undefined) {
      this.#tickets.delete(ticket);
    }
    return expires !== undefined && expires > this.now()
      ? undefined
      : { status: 401, message: "Missing, used or expired ticket. Ask for a new one." };
  }
}
