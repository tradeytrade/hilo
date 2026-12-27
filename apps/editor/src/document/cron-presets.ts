/** A schedule as a person picks it. `custom` keeps any other cron expression as it is. */
export type CronPreset =
  | { readonly kind: "minutes"; readonly every: number }
  | { readonly kind: "hourly"; readonly minute: number }
  | { readonly kind: "daily"; readonly hour: number; readonly minute: number }
  | {
      readonly kind: "weekly";
      readonly hour: number;
      readonly minute: number;
      /** 0 = Sunday … 6 = Saturday, sorted. */
      readonly days: readonly number[];
    }
  | {
      readonly kind: "monthly";
      readonly hour: number;
      readonly minute: number;
      readonly day: number;
    }
  | { readonly kind: "custom"; readonly cron: string };

export const MINUTE_STEPS = [1, 2, 5, 10, 15, 20, 30] as const;
export const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

const NUMBER = /^\d+$/;

function inRange(text: string, min: number, max: number): number | undefined {
  if (!NUMBER.test(text)) {
    return undefined;
  }
  const value = Number(text);
  return value >= min && value <= max ? value : undefined;
}

/** "1-5" or "1,3,5" (7 counts as Sunday) → sorted days, or undefined. */
function daysOf(text: string): number[] | undefined {
  const days = new Set<number>();
  for (const part of text.split(",")) {
    const range = /^(\d)-(\d)$/.exec(part);
    if (range !== null) {
      const from = Number(range[1]);
      const to = Number(range[2]);
      if (from > to || to > 7) {
        return undefined;
      }
      for (let day = from; day <= to; day += 1) {
        days.add(day % 7);
      }
      continue;
    }
    const day = inRange(part, 0, 7);
    if (day === undefined) {
      return undefined;
    }
    days.add(day % 7);
  }
  return [...days].sort((a, b) => a - b);
}

/** Reads a cron expression as one of the presets, or as `custom`. */
export function toPreset(cron: string): CronPreset {
  const text = cron.trim().replace(/\s+/g, " ");
  const [minute = "", hour = "", day = "", month = "", weekday = "", ...rest] = text.split(" ");
  const custom: CronPreset = { kind: "custom", cron: text };
  if (rest.length > 0 || month !== "*") {
    return custom;
  }
  const every = /^\*\/(\d+)$/.exec(minute)?.[1];
  if (minute === "*" && hour === "*" && day === "*" && weekday === "*") {
    return { kind: "minutes", every: 1 };
  }
  if (every !== undefined && hour === "*" && day === "*" && weekday === "*") {
    const step = Number(every);
    return (MINUTE_STEPS as readonly number[]).includes(step)
      ? { kind: "minutes", every: step }
      : custom;
  }
  const m = inRange(minute, 0, 59);
  if (m === undefined) {
    return custom;
  }
  if (hour === "*") {
    return day === "*" && weekday === "*" ? { kind: "hourly", minute: m } : custom;
  }
  const h = inRange(hour, 0, 23);
  if (h === undefined) {
    return custom;
  }
  if (day === "*" && weekday === "*") {
    return { kind: "daily", hour: h, minute: m };
  }
  if (day === "*") {
    const days = daysOf(weekday);
    return days === undefined || days.length === 0
      ? custom
      : { kind: "weekly", hour: h, minute: m, days };
  }
  const d = inRange(day, 1, 31);
  return d !== undefined && weekday === "*"
    ? { kind: "monthly", hour: h, minute: m, day: d }
    : custom;
}

/** The cron expression of a preset. */
export function toCron(preset: CronPreset): string {
  switch (preset.kind) {
    case "minutes":
      return preset.every === 1 ? "* * * * *" : `*/${String(preset.every)} * * * *`;
    case "hourly":
      return `${String(preset.minute)} * * * *`;
    case "daily":
      return `${String(preset.minute)} ${String(preset.hour)} * * *`;
    case "weekly":
      return `${String(preset.minute)} ${String(preset.hour)} * * ${preset.days.join(",")}`;
    case "monthly":
      return `${String(preset.minute)} ${String(preset.hour)} ${String(preset.day)} * *`;
    case "custom":
      return preset.cron;
  }
}

const pad = (value: number): string => String(value).padStart(2, "0");

function list(names: readonly string[]): string {
  return names.length <= 1
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

function ordinal(day: number): string {
  const ones = day % 10;
  const teen = day % 100 >= 11 && day % 100 <= 13;
  const suffix = teen ? "th" : ones === 1 ? "st" : ones === 2 ? "nd" : ones === 3 ? "rd" : "th";
  return `${String(day)}${suffix}`;
}

/** What a schedule means, in a sentence. */
export function describeSchedule(cron: string): string {
  const preset = toPreset(cron);
  switch (preset.kind) {
    case "minutes":
      return preset.every === 1 ? "Every minute" : `Every ${String(preset.every)} minutes`;
    case "hourly":
      return preset.minute === 0
        ? "Every hour, on the hour"
        : `Every hour, at ${String(preset.minute)} past`;
    case "daily":
      return `Every day at ${pad(preset.hour)}:${pad(preset.minute)}`;
    case "weekly": {
      const time = `${pad(preset.hour)}:${pad(preset.minute)}`;
      const days = preset.days.join(",");
      if (days === "1,2,3,4,5") {
        return `Every weekday (Monday to Friday) at ${time}`;
      }
      if (days === "0,6") {
        return `Every weekend day at ${time}`;
      }
      return `Every ${list(preset.days.map((day) => DAY_NAMES[day] ?? ""))} at ${time}`;
    }
    case "monthly":
      return `On the ${ordinal(preset.day)} of every month at ${pad(preset.hour)}:${pad(preset.minute)}${preset.day > 28 ? " (skipped in shorter months)" : ""}`;
    case "custom":
      return `Custom schedule: ${preset.cron}`;
  }
}
