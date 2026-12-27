import { describe, expect, it } from "vitest";
import { CronSchedule } from "./cron-schedule";

const at = (iso: string): number => Date.parse(iso);
const iso = (times: number[]): string[] => times.map((time) => new Date(time).toISOString());

describe("CronSchedule", () => {
  it("finds the next Mondays at 09:00 UTC", () => {
    // 2026-12-06 is a Sunday.
    expect(iso(new CronSchedule("0 9 * * 1").next(at("2026-12-06T12:00:00Z"), 2))).toEqual([
      "2026-12-07T09:00:00.000Z",
      "2026-12-14T09:00:00.000Z",
    ]);
  });

  it("uses wall-clock time in the schedule's timezone, across a DST change", () => {
    const madrid = new CronSchedule("0 9 * * *", "Europe/Madrid");
    // CET (UTC+1) in winter, CEST (UTC+2) after 2027-03-28.
    expect(iso(madrid.next(at("2027-03-27T12:00:00Z"), 2))).toEqual([
      "2027-03-28T07:00:00.000Z",
      "2027-03-29T07:00:00.000Z",
    ]);
    expect(iso(madrid.next(at("2026-12-06T12:00:00Z")))).toEqual(["2026-12-07T08:00:00.000Z"]);
  });

  it("handles steps, ranges and lists", () => {
    const every15 = new CronSchedule("*/15 * * * *");
    expect(iso(every15.next(at("2026-12-06T10:07:00Z"), 3))).toEqual([
      "2026-12-06T10:15:00.000Z",
      "2026-12-06T10:30:00.000Z",
      "2026-12-06T10:45:00.000Z",
    ]);
    expect(new CronSchedule("30 8-10 * * 1-5").matches(at("2026-12-07T09:30:00Z"))).toBe(true);
    expect(new CronSchedule("30 8-10 * * 1-5").matches(at("2026-12-06T09:30:00Z"))).toBe(false);
    expect(new CronSchedule("5,35 * * * *").matches(at("2026-12-06T09:35:59Z"))).toBe(true);
  });

  it("fires on either day field when both are set, and treats 7 as Sunday", () => {
    // The 1st of the month, or any Sunday.
    const either = new CronSchedule("0 0 1 * 7");
    expect(either.matches(at("2026-12-01T00:00:00Z"))).toBe(true); // a Tuesday
    expect(either.matches(at("2026-12-06T00:00:00Z"))).toBe(true); // a Sunday
    expect(either.matches(at("2026-12-07T00:00:00Z"))).toBe(false);
  });

  it("lists the runs missed in a span", () => {
    const hourly = new CronSchedule("0 * * * *");
    expect(hourly.between(at("2026-12-06T09:30:00Z"), at("2026-12-06T12:10:00Z"))).toHaveLength(3);
  });

  it("looks far ahead quickly, also for a rare schedule", () => {
    const started = Date.now();
    expect(iso(new CronSchedule("0 0 29 2 *").next(at("2026-12-06T00:00:00Z"), 1, 1500))).toEqual([
      "2028-02-29T00:00:00.000Z",
    ]);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("explains a bad expression or timezone", () => {
    expect(() => new CronSchedule("61 * * * *")).toThrow(/minute must be between 0 and 59/);
    expect(() => new CronSchedule("0 9 * * 1", "Mars/Olympus")).toThrow(/not a timezone/);
  });
});
