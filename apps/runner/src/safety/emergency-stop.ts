import type { KillSwitch } from "@hilo/engine";
import { z } from "zod";
import type { HiloDatabase } from "../db/database";
import { deleteSetting, getSetting, setSetting } from "../db/settings";

const KEY = "kill-switch";
const Stored = z.object({ reason: z.string().max(500), at: z.number() });

export interface KillSwitchView {
  readonly on: boolean;
  readonly reason: string | undefined;
  /** When it was pressed (ms since the epoch). */
  readonly at: number | undefined;
}

/**
 * The kill switch as the user presses it (M6, review R10). Pressing it stops every run, refuses to
 * sign anything, ends every schedule grant and pauses the schedules. It stays on across restarts
 * until reset with the vault password. (The runner's own shutdown trips the switch too, but that is
 * not a press and is not remembered.)
 */
export class EmergencyStop {
  #view: KillSwitchView = { on: false, reason: undefined, at: undefined };

  constructor(
    private readonly db: HiloDatabase,
    private readonly killSwitch: KillSwitch,
    private readonly publish: (view: KillSwitchView) => void,
    private readonly now: () => number = Date.now,
  ) {
    const stored = getSetting(db, KEY);
    if (stored !== undefined) {
      const parsed = Stored.safeParse(JSON.parse(stored));
      // A damaged record still means "on": the safe reading.
      const { reason, at } = parsed.success
        ? parsed.data
        : { reason: "The kill switch was on when the runner stopped.", at: now() };
      this.#view = { on: true, reason, at };
      killSwitch.trip(reason);
    }
  }

  view(): KillSwitchView {
    return this.#view;
  }

  /** Stops everything at once. Needs no password: stopping must always be one click. */
  press(reason = "The kill switch was pressed in the editor."): KillSwitchView {
    if (!this.#view.on) {
      const at = this.now();
      setSetting(this.db, KEY, JSON.stringify({ reason, at }));
      this.#view = { on: true, reason, at };
      this.killSwitch.trip(reason);
      this.publish(this.#view);
    }
    return this.#view;
  }

  /** Lets runs and signing start again. The route asks for the vault password first. */
  reset(): KillSwitchView {
    deleteSetting(this.db, KEY);
    this.killSwitch.reset();
    this.#view = { on: false, reason: undefined, at: undefined };
    this.publish(this.#view);
    return this.#view;
  }
}
