import { formatAmount } from "./amount";
import { itemTypeOf, type DataPinType, type PinType } from "./pin-types";
import { listItems, type TypedValue } from "./values";

export type ConnectionKind = "same" | "convert" | "incompatible";

/** Safe implicit conversions (docs/ARCHITECTURE.md §3.1). Anything else needs an explicit node. */
export const CONVERSIONS: Readonly<Partial<Record<DataPinType, readonly DataPinType[]>>> = {
  number: ["string"],
  boolean: ["string"],
  address: ["string"],
  txHash: ["string"],
  amount: ["string"],
  wallet: ["address"],
  token: ["address"],
  "list<wallet>": ["list<address>"],
  "list<token>": ["list<address>"],
};

/** How an output of type `from` may connect to an input. Shared by the editor and the engine. */
export function connectionKind(
  from: PinType,
  to: PinType,
  accepts: readonly DataPinType[] = [],
): ConnectionKind {
  if (from === to) {
    return "same";
  }
  if (from === "exec" || to === "exec") {
    return "incompatible";
  }
  if (accepts.includes(from)) {
    return "same";
  }
  return CONVERSIONS[from]?.includes(to) === true ? "convert" : "incompatible";
}

/** How to join a single value and a list of the same thing. */
export function listHint(from: PinType, to: PinType): string {
  if (itemTypeOf(to) === from) {
    return " Use Make List to turn it into a list.";
  }
  return itemTypeOf(from) === to ? " Use For Each to go through the list one by one." : "";
}

/** Converts a value for an input pin. Throws when the value cannot be represented safely. */
export function convertValue(
  typed: TypedValue,
  to: DataPinType,
  accepts: readonly DataPinType[] = [],
): TypedValue {
  if (typed.type === to || accepts.includes(typed.type)) {
    return typed;
  }
  const items = listItems(typed);
  const item = itemTypeOf(to);
  if (items !== undefined && item !== undefined && CONVERSIONS[typed.type]?.includes(to)) {
    // Each converted item has the type the new list holds.
    return { type: to, value: items.map((each) => convertValue(each, item).value) } as TypedValue;
  }
  if (to === "string") {
    switch (typed.type) {
      case "number":
      case "boolean":
        return { type: "string", value: String(typed.value) };
      case "address":
        return { type: "string", value: typed.value };
      case "txHash":
        return { type: "string", value: typed.value.hash };
      case "amount":
        return { type: "string", value: formatAmount(typed.value) };
      default:
        break;
    }
  }
  if (to === "address") {
    if (typed.type === "wallet") {
      return { type: "address", value: typed.value.address };
    }
    if (typed.type === "token") {
      if (typed.value.address === "native") {
        throw new Error(
          typed.value.family === "solana"
            ? `${typed.value.symbol} is the native coin and has no mint address. Use an SPL token.`
            : `${typed.value.symbol} is the native coin and has no contract address. Use an ERC-20 token.`,
        );
      }
      return { type: "address", value: typed.value.address };
    }
  }
  throw new Error(`A ${typed.type} cannot be used where a ${to} is expected.`);
}
