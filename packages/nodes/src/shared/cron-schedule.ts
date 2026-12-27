import { cronError } from "./cron";

const LIMITS: readonly (readonly [number, number])[] = [
  [0, 59],
  [0, 23],
  [1, 31],
  [1, 12],
  [0, 7],
];

/** One field as the set of values it allows. */
function expand(text: string, [min, max]: readonly [number, number]): Set<number> {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const [range = "", stepText] = part.split("/");
    const step = stepText === undefined ? 1 : Number(stepText);
    let from = min;
    let to = max;
    if (range !== "*") {
      const [a = "", b] = range.split("-");
      from = Number(a);
      // "5/15" means from 5 to the end, every 15.
      to = b === undefined ? (stepText === undefined ? from : max) : Number(b);
    }
    for (let value = from; value <= to; value += step) {
      values.add(value);
    }
  }
  return values;
}

/** A parsed five-part schedule, checked against wall-clock time in one IANA timezone. */
export class CronSchedule {
  readonly #minutes: Set<number>;
  readonly #hours: Set<number>;
  readonly #days: Set<number>;
  readonly #months: Set<number>;
  readonly #weekdays: Set<number>;
  /** Classic cron: when both day fields are restricted, either one matching is enough. */
  readonly #eitherDay: boolean;
  readonly #format: Intl.DateTimeFormat;

  constructor(expression: string, timezone = "UTC") {
    const error = cronError(expression);
    if (error !== undefined) {
      throw new Error(error);
    }
    const parts = expression.trim().split(/\s+/);
    const [minute, hour, day, month, weekday] = parts.map((part, i) =>
      expand(part, LIMITS[i] ?? [0, 0]),
    );
    this.#minutes = minute ?? new Set();
    this.#hours = hour ?? new Set();
    this.#days = day ?? new Set();
    this.#months = month ?? new Set();
    this.#weekdays = new Set([...(weekday ?? [])].map((value) => value % 7));
    this.#eitherDay = parts[2] !== "*" && parts[4] !== "*";
    try {
      this.#format = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        hourCycle: "h23",
        year: "numeric",
        month: "numeric",
        day: "numeric",
        hour: "numeric",
        minute: "numeric",
        weekday: "short",
      });
    } catch {
      throw new Error(`"${timezone}" is not a timezone. Use a name like UTC or Europe/Madrid.`);
    }
  }

  /**
   * Whether the schedule fires in the minute that contains `time` (ms since the epoch). When it
   * does not, also how many minutes can be skipped safely: the rest of the hour when the hour or
   * the day is wrong.
   */
  #check(time: number): { readonly fires: boolean; readonly skip: number } {
    const fields: Record<string, string> = {};
    for (const { type, value } of this.#format.formatToParts(time)) {
      fields[type] = value;
    }
    const weekday = WEEKDAYS.indexOf(fields.weekday ?? "");
    const dayOk = this.#days.has(Number(fields.day));
    const weekdayOk = this.#weekdays.has(weekday);
    const hourOk =
      this.#hours.has(Number(fields.hour)) &&
      this.#months.has(Number(fields.month)) &&
      (this.#eitherDay ? dayOk || weekdayOk : dayOk && weekdayOk);
    if (!hourOk) {
      return { fires: false, skip: 60 - Number(fields.minute) };
    }
    return { fires: this.#minutes.has(Number(fields.minute)), skip: 1 };
  }

  /** Whether the schedule fires in the minute that contains `time` (ms since the epoch). */
  matches(time: number): boolean {
    return this.#check(time).fires;
  }

  /**
   * The minutes (their start, in ms) after `from` and up to `to` when it fires, at most `limit`.
   * Steps minute by minute, so keep the span reasonable (the scheduler looks at days, not years).
   */
  between(from: number, to: number, limit = 1000): number[] {
    const found: number[] = [];
    let minute = Math.floor(from / MINUTE) * MINUTE + MINUTE;
    while (minute <= to && found.length < limit) {
      const { fires, skip } = this.#check(minute);
      if (fires) {
        found.push(minute);
      }
      minute += Math.max(1, skip) * MINUTE;
    }
    return found;
  }

  /** The next `count` times it fires after `from`, looking at most `days` ahead. */
  next(from: number, count = 1, days = 400): number[] {
    return this.between(from, from + days * DAY, count);
  }
}

export const MINUTE = 60_000;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAY = 24 * 60 * MINUTE;
