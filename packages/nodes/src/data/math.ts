import { HiloError, defineDynamicNode } from "@hilo/engine";
import {
  addAmounts,
  compareAmounts,
  divideAmount,
  multiplyAmount,
  subtractAmounts,
  type Amount,
} from "@hilo/graph";
import { z } from "zod";
import { amountInput, dataPinOf, numberInput } from "../shared/values";

const OPERATIONS = ["add", "subtract", "multiply", "divide", "min", "max"] as const;
type Operation = (typeof OPERATIONS)[number];
type Scaling = "multiply" | "divide";

/** Amounts are multiplied and divided by plain numbers, never by other amounts. */
function isScaling(operation: Operation): operation is Scaling {
  return operation === "multiply" || operation === "divide";
}

function numberMath(operation: Operation, a: number, b: number): number {
  switch (operation) {
    case "add":
      return a + b;
    case "subtract":
      return a - b;
    case "multiply":
      return a * b;
    case "divide":
      if (b === 0) {
        throw new HiloError("bad-value", "Cannot divide by zero.");
      }
      return a / b;
    case "min":
      return Math.min(a, b);
    case "max":
      return Math.max(a, b);
  }
}

function amountMath(operation: Exclude<Operation, Scaling>, a: Amount, b: Amount): Amount {
  switch (operation) {
    case "add":
      return addAmounts(a, b);
    case "subtract":
      return subtractAmounts(a, b);
    case "min":
      return compareAmounts(a, b) <= 0 ? a : b;
    case "max":
      return compareAmounts(a, b) >= 0 ? a : b;
  }
}

export const mathNode = defineDynamicNode({
  type: "data.math",
  title: "Math",
  category: "data",
  description:
    "Calculates with two numbers, or with amounts of the same token. Amounts stay exact and round down.",
  example: "Take 30 % of a balance: amount × 0.3.",
  config: z.object({
    valueType: z.enum(["number", "amount"]).default("number"),
    operation: z.enum(OPERATIONS).default("add"),
  }),
  pins: ({ valueType, operation }) => ({
    inputs: {
      a: dataPinOf(valueType, "A"),
      b: dataPinOf(isScaling(operation) ? "number" : valueType, "B"),
    },
    outputs: { result: dataPinOf(valueType, "Result") },
  }),
  run: ({ inputs, config: { valueType, operation } }) => {
    if (valueType === "number") {
      const result = numberMath(operation, numberInput(inputs, "a"), numberInput(inputs, "b"));
      return { outputs: { result } };
    }
    const a = amountInput(inputs, "a");
    if (isScaling(operation)) {
      const scale = operation === "multiply" ? multiplyAmount : divideAmount;
      return { outputs: { result: scale(a, numberInput(inputs, "b")) } };
    }
    return { outputs: { result: amountMath(operation, a, amountInput(inputs, "b")) } };
  },
});
