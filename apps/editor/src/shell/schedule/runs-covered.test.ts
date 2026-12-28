import { GraphNodeSchema, type GraphNode } from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { runsCovered } from "./runs-covered";

/** A Monday. */
const NOW = Date.parse("2026-12-07T09:00:30Z");

const trigger = (cron: string, type = "trigger.schedule"): GraphNode =>
  GraphNodeSchema.parse({
    id: "t",
    type,
    position: { x: 0, y: 0 },
    config: { cron, timezone: "UTC" },
  });

describe("how many runs a schedule's grant covers", () => {
  it("counts them, and names the last", () => {
    expect(runsCovered(trigger("0 9 * * 1"), NOW, 720)).toEqual({
      count: 4,
      more: false,
      last: Date.parse("2027-01-04T09:00:00Z"),
      next: Date.parse("2026-12-14T09:00:00Z"),
    });
  });

  it("says when none is covered, and which is next", () => {
    expect(runsCovered(trigger("0 9 * * 1"), NOW, 24)).toEqual({
      count: 0,
      more: false,
      last: undefined,
      next: Date.parse("2026-12-14T09:00:00Z"),
    });
  });

  it("stops counting at a hundred", () => {
    expect(runsCovered(trigger("* * * * *"), NOW, 24)).toMatchObject({ count: 100, more: true });
  });

  it("has nothing to say about other triggers or an invalid schedule", () => {
    expect(runsCovered(trigger("* * * * *", "trigger.onBalanceChange"), NOW, 24)).toBeUndefined();
    expect(runsCovered(trigger("nonsense"), NOW, 24)).toBeUndefined();
    expect(runsCovered(undefined, NOW, 24)).toBeUndefined();
  });
});
