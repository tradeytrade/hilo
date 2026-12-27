import { describe, expect, it } from "vitest";
import { describeSchedule, toCron, toPreset, type CronPreset } from "./cron-presets";

describe("cron presets", () => {
  it.each<[string, CronPreset, string]>([
    ["* * * * *", { kind: "minutes", every: 1 }, "Every minute"],
    ["*/15 * * * *", { kind: "minutes", every: 15 }, "Every 15 minutes"],
    ["0 * * * *", { kind: "hourly", minute: 0 }, "Every hour, on the hour"],
    ["5 * * * *", { kind: "hourly", minute: 5 }, "Every hour, at 5 past"],
    ["30 7 * * *", { kind: "daily", hour: 7, minute: 30 }, "Every day at 07:30"],
    ["0 9 * * 1", { kind: "weekly", hour: 9, minute: 0, days: [1] }, "Every Monday at 09:00"],
    [
      "0 9 * * 1,5",
      { kind: "weekly", hour: 9, minute: 0, days: [1, 5] },
      "Every Monday and Friday at 09:00",
    ],
    [
      "0 9 * * 1,3,5",
      { kind: "weekly", hour: 9, minute: 0, days: [1, 3, 5] },
      "Every Monday, Wednesday and Friday at 09:00",
    ],
    [
      "0 18 * * 1,2,3,4,5",
      { kind: "weekly", hour: 18, minute: 0, days: [1, 2, 3, 4, 5] },
      "Every weekday (Monday to Friday) at 18:00",
    ],
    [
      "0 9 1 * *",
      { kind: "monthly", hour: 9, minute: 0, day: 1 },
      "On the 1st of every month at 09:00",
    ],
    [
      "0 9 31 * *",
      { kind: "monthly", hour: 9, minute: 0, day: 31 },
      "On the 31st of every month at 09:00 (skipped in shorter months)",
    ],
  ])("%s ⇄ %j: %s", (cron, preset, sentence) => {
    expect(toPreset(cron)).toEqual(preset);
    expect(toCron(preset)).toBe(cron);
    expect(describeSchedule(cron)).toBe(sentence);
  });

  it("reads ranges and Sunday as 7", () => {
    expect(toPreset("0 9 * * 1-5")).toEqual({
      kind: "weekly",
      hour: 9,
      minute: 0,
      days: [1, 2, 3, 4, 5],
    });
    expect(toPreset("0 9 * * 6,7")).toMatchObject({ days: [0, 6] });
    expect(describeSchedule("0 10 * * 0,6")).toBe("Every weekend day at 10:00");
  });

  it("keeps anything else as a custom schedule", () => {
    for (const cron of [
      "*/7 * * * *",
      "0 9 * 1 *",
      "0 9 1 * 1",
      "0 8-17 * * *",
      "0 9 * * *  extra",
    ]) {
      expect(toPreset(cron).kind).toBe("custom");
    }
    expect(describeSchedule("0 8-17 * * *")).toBe("Custom schedule: 0 8-17 * * *");
  });

  it("names ordinals correctly", () => {
    expect(describeSchedule("0 9 2 * *")).toMatch(/2nd/);
    expect(describeSchedule("0 9 3 * *")).toMatch(/3rd/);
    expect(describeSchedule("0 9 11 * *")).toMatch(/11th/);
    expect(describeSchedule("0 9 12 * *")).toMatch(/12th/);
    expect(describeSchedule("0 9 13 * *")).toMatch(/13th/);
    expect(describeSchedule("0 9 21 * *")).toMatch(/21st/);
    expect(describeSchedule("0 9 22 * *")).toMatch(/22nd/);
    expect(describeSchedule("0 9 24 * *")).toMatch(/24th/);
  });
});
