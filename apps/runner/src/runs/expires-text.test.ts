import { describe, expect, it } from "vitest";
import { expiresText } from "./expires-text";

describe("expiresText", () => {
  it("says when, on this machine's clock, and how long after the quote", () => {
    const at = new Date(2026, 11, 21, 20, 32, 17).getTime();
    expect(expiresText(at, 300)).toBe("At 20:32:17, 5 minutes after the quote");
    expect(expiresText(at, 60)).toBe("At 20:32:17, 1 minute after the quote");
    expect(expiresText(at, 90)).toBe("At 20:32:17, 90 seconds after the quote");
  });
});
