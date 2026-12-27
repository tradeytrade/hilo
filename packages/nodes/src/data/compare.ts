import { defineDynamicNode } from "@hilo/engine";
import { compareAmounts, pin } from "@hilo/graph";
import { z } from "zod";
import { amountInput, dataPinOf, numberInput } from "../shared/values";

const CHECKS = {
  "=": (order: number) => order === 0,
  "≠": (order: number) => order !== 0,
  "<": (order: number) => order < 0,
  "≤": (order: number) => order <= 0,
  ">": (order: number) => order > 0,
  "≥": (order: number) => order >= 0,
} as const;

export const compareNode = defineDynamicNode({
  type: "data.compare",
  title: "Compare",
  category: "data",
  description: "Compares two numbers, or two amounts of the same token.",
  example: "Balance ≥ 10 USDC, connected to Condition in Branch.",
  config: z.object({
    valueType: z.enum(["number", "amount"]).default("number"),
    operator: z.enum(["=", "≠", "<", "≤", ">", "≥"]).default("="),
  }),
  pins: ({ valueType }) => ({
    inputs: { a: dataPinOf(valueType, "A"), b: dataPinOf(valueType, "B") },
    outputs: { result: pin.boolean({ label: "Result" }) },
  }),
  run: ({ inputs, config: { valueType, operator } }) => {
    const order =
      valueType === "number"
        ? numberInput(inputs, "a") - numberInput(inputs, "b")
        : compareAmounts(amountInput(inputs, "a"), amountInput(inputs, "b"));
    return { outputs: { result: CHECKS[operator](order) } };
  },
});
