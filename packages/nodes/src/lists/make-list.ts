import { defineDynamicNode } from "@hilo/engine";
import { ITEM_PIN_TYPES, listOf, type DataPin, type TypedValue } from "@hilo/graph";
import { z } from "zod";

export const MAX_MAKE_LIST_INPUTS = 8;

export const makeListNode = defineDynamicNode({
  type: "list.make",
  title: "Make List",
  category: "lists",
  description:
    "Joins values into one list, in order. An input also takes a whole list, so it can join lists.",
  example: "Put two wallets together, or add one token to a list.",
  config: z.object({
    type: z.enum(ITEM_PIN_TYPES).default("wallet"),
    items: z.number().int().min(1).max(MAX_MAKE_LIST_INPUTS).default(2),
  }),
  pins: ({ type, items }) => ({
    inputs: Object.fromEntries(
      Array.from({ length: items }, (_, i): [string, DataPin] => [
        `item${String(i + 1)}`,
        { type, label: `Item ${String(i + 1)}`, accepts: [listOf(type)], optional: true },
      ]),
    ),
    outputs: { list: { type: listOf(type), label: "List", accepts: [], optional: false } },
  }),
  run: ({ inputs, config }) => {
    const list = Array.from(
      { length: config.items },
      (_, i): unknown => inputs[`item${String(i + 1)}`],
    ).flatMap((value) =>
      value === undefined ? [] : Array.isArray(value) ? (value as unknown[]) : [value],
    );
    // The engine checks the list against the output pin.
    return { outputs: { list: list as TypedValue["value"] } };
  },
});
