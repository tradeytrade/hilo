import { z } from "zod";

/** The types a list can hold. Lists do not nest. */
export const ITEM_PIN_TYPES = ["wallet", "token", "amount", "address", "number", "string"] as const;
export type ItemPinType = (typeof ITEM_PIN_TYPES)[number];

/** A list of one item type. A plain string, so saved scripts and wires treat it like any type. */
export type ListPinType = `list<${ItemPinType}>`;

/**
 * Every pin type a node can expose. `exec` carries control flow; all others carry data.
 * See docs/ARCHITECTURE.md §3.1 for the runtime value of each type.
 */
export const PIN_TYPES = [
  "exec",
  "wallet",
  "amount",
  "number",
  "address",
  "chain",
  "token",
  "boolean",
  "string",
  "txHash",
  "list<wallet>",
  "list<token>",
  "list<amount>",
  "list<address>",
  "list<number>",
  "list<string>",
] as const;

export type PinType = (typeof PIN_TYPES)[number];

/** Pin types that carry a value (everything except `exec`). */
export type DataPinType = Exclude<PinType, "exec">;

export const PinTypeSchema = z.enum(PIN_TYPES);

export function isPinType(value: unknown): value is PinType {
  return PinTypeSchema.safeParse(value).success;
}

/** The list type holding `item`, e.g. `wallet` → `list<wallet>`. */
export function listOf<T extends ItemPinType>(item: T): `list<${T}>` {
  return `list<${item}>`;
}

/** What a list type holds, or undefined for a type that is not a list. */
export function itemTypeOf(type: PinType): ItemPinType | undefined {
  return ITEM_PIN_TYPES.find((item) => listOf(item) === type);
}

export function isListPinType(type: PinType): type is ListPinType {
  return itemTypeOf(type) !== undefined;
}

export function isDataPinType(type: PinType): type is DataPinType {
  return type !== "exec";
}
