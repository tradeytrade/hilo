import { describe, expect, it } from "vitest";
import { NODE_CATEGORIES, categoryLabel } from "./categories";

describe("node categories", () => {
  it("has unique ids", () => {
    const ids = NODE_CATEGORIES.map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("starts with triggers so the palette leads with entry points", () => {
    expect(NODE_CATEGORIES[0].id).toBe("triggers");
  });

  it("returns human labels", () => {
    expect(categoryLabel("flow")).toBe("Flow control");
  });
});
