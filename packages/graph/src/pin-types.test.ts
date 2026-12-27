import { describe, expect, it } from "vitest";
import {
  ITEM_PIN_TYPES,
  PIN_TYPES,
  isDataPinType,
  isListPinType,
  isPinType,
  itemTypeOf,
  listOf,
} from "./pin-types";

describe("pin types", () => {
  it("has unique pin type names", () => {
    expect(new Set(PIN_TYPES).size).toBe(PIN_TYPES.length);
  });

  it("recognizes known pin types and rejects others", () => {
    expect(isPinType("amount")).toBe(true);
    expect(isPinType("exec")).toBe(true);
    expect(isPinType("float")).toBe(false);
    expect(isPinType(42)).toBe(false);
  });

  it("treats every type except exec as a data pin", () => {
    const data = PIN_TYPES.filter(isDataPinType);
    expect(data).not.toContain("exec");
    expect(data).toHaveLength(PIN_TYPES.length - 1);
  });

  it("names a list after what it holds", () => {
    expect(listOf("wallet")).toBe("list<wallet>");
    expect(itemTypeOf("list<amount>")).toBe("amount");
    expect(itemTypeOf("amount")).toBeUndefined();
    expect(PIN_TYPES.filter(isListPinType)).toEqual(ITEM_PIN_TYPES.map(listOf));
  });
});
