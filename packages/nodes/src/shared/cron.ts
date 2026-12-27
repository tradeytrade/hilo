import { z } from "zod";

const FIELDS = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day of month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12 },
  { name: "day of week", min: 0, max: 7 },
] as const;

const PART = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/;

function fieldError(text: string, field: (typeof FIELDS)[number]): string | undefined {
  for (const part of text.split(",")) {
    const match = PART.exec(part);
    if (match === null) {
      return `"${part}" is not a valid ${field.name}.`;
    }
    const [from, to] = [match[1], match[2]].map((n) => (n === undefined ? undefined : Number(n)));
    if ([from, to].some((n) => n !== undefined && (n < field.min || n > field.max))) {
      return `The ${field.name} must be between ${String(field.min)} and ${String(field.max)}.`;
    }
    if (from !== undefined && to !== undefined && from > to) {
      return `The ${field.name} range "${part}" is backwards.`;
    }
    if (match[3] !== undefined && Number(match[3]) === 0) {
      return `The ${field.name} step cannot be zero.`;
    }
  }
  return undefined;
}

/** Explains what is wrong with a five-part cron schedule, or returns undefined if it is valid. */
export function cronError(expression: string): string | undefined {
  const parts = expression.trim().split(/\s+/);
  if (parts.length !== FIELDS.length) {
    return "A schedule has five parts: minute, hour, day of month, month and day of week.";
  }
  for (const [i, field] of FIELDS.entries()) {
    const error = fieldError(parts[i] ?? "", field);
    if (error !== undefined) {
      return error;
    }
  }
  return undefined;
}

export const CronSchema = z.string().superRefine((value, context) => {
  const message = cronError(value);
  if (message !== undefined) {
    context.addIssue({ code: "custom", message });
  }
});
