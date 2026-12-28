import type { Policies, Policy } from "./policies";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TICK_MS = 60_000;

const date = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

/** "Thu 31 Dec, 10:00", in this computer's time. */
export function dateText(at: number): string {
  return date.format(at);
}

/** When to warn that a policy expires, given how long it lasts (ADR-0028 §C4). Oldest first. */
export function warningTimes(startedAt: number, expiresAt: number): number[] {
  const life = expiresAt - startedAt;
  if (life > 7 * DAY) {
    return [expiresAt - 3 * DAY, expiresAt - DAY];
  }
  if (life > DAY) {
    return [expiresAt - DAY];
  }
  return life >= 3 * HOUR ? [expiresAt - HOUR] : [];
}

/** "in 3 days", "in 50 minutes": rounded, for a message. */
function untilText(ms: number): string {
  const [amount, unit] =
    ms >= 36 * HOUR
      ? [Math.round(ms / DAY), "day"]
      : ms >= 90 * 60_000
        ? [Math.round(ms / HOUR), "hour"]
        : [Math.max(1, Math.round(ms / 60_000)), "minute"];
  return `in ${String(amount)} ${unit}${amount === 1 ? "" : "s"}`;
}

/**
 * Tells the owner what they would not see otherwise: that a rule or schedule is about to expire, that
 * a rule did, and what the restart paused. In the console and, if it is set up, on Telegram.
 */
export class PolicyNews {
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(
    private readonly o: {
      readonly policies: Policies;
      /** The script a schedule's grant is for. */
      readonly scheduleName: (grantId: string) => string | undefined;
      readonly announce: (message: string) => void;
      readonly now?: () => number;
    },
  ) {
    o.policies.onStop((policy, reason, how) => {
      // Its schedule tells when a grant ends.
      if (policy.kind === "rule" && how === "ended" && reason === "It expired.") {
        o.announce(`${this.#name(policy)} expired. Renew it in Settings to go on.`);
      }
    });
  }

  start(): void {
    this.restarted();
    this.tick();
    this.#timer ??= setInterval(() => {
      this.tick();
    }, TICK_MS);
    this.#timer.unref();
  }

  stop(): void {
    clearInterval(this.#timer);
    this.#timer = undefined;
  }

  /** One message for everything the restart paused. */
  restarted(): void {
    const names = this.o.policies.restarted.flatMap((id) => {
      const policy = this.o.policies.peek(id);
      return policy?.state === "paused" ? [this.#name(policy)] : [];
    });
    if (names.length > 0) {
      this.o.announce(
        `The runner restarted. Paused until you resume ${names.length === 1 ? "it" : "them"}: ${names.join("; ")}.`,
      );
    }
  }

  /** Sends each warning once; one whose time passed while Hilo was off comes now. */
  tick(): void {
    const now = (this.o.now ?? Date.now)();
    for (const policy of this.o.policies.list()) {
      if (policy.state === "expired") {
        continue;
      }
      const due = warningTimes(policy.startedAt, policy.expiresAt).filter((at) => at <= now).length;
      if (due > policy.warned) {
        this.o.policies.setWarned(policy.id, due);
        this.o.announce(
          `${this.#name(policy)} expires ${untilText(policy.expiresAt - now)} (${dateText(policy.expiresAt)}). Renew it to go on after that.`,
        );
      }
    }
  }

  #name(policy: Policy): string {
    return policy.kind === "rule"
      ? `The rule "${policy.definition.name}"`
      : `The schedule of "${this.o.scheduleName(policy.id) ?? policy.definition.scriptId}"`;
  }
}
