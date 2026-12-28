import type { HiloDatabase } from "../db/database";
import { getSetting, setSetting } from "../db/settings";

const KEY = "mainnet";

/**
 * Whether the owner turned mainnet on (ADR-0028). It lives in the runner's own settings, off until
 * it is turned on in the editor, and everything that reads or writes a mainnet asks it each time.
 */
export class MainnetSwitch {
  #on: boolean;

  constructor(private readonly db: HiloDatabase) {
    this.#on = getSetting(db, KEY) === "on";
  }

  readonly isOn = (): boolean => this.#on;

  /** Whether it was ever turned on: the notice about real money is shown the first time only. */
  get seen(): boolean {
    return getSetting(this.db, KEY) !== undefined;
  }

  set(on: boolean): void {
    setSetting(this.db, KEY, on ? "on" : "off");
    this.#on = on;
  }
}
