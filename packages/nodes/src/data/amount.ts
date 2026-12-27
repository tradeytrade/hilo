import { defineNode } from "@hilo/engine";
import { numberToDecimal, parseAmount, pin } from "@hilo/graph";
import { z } from "zod";

export const amountNode = defineNode({
  type: "data.amount",
  title: "Amount",
  category: "data",
  description:
    "An exact amount of a token. A number wired to Override replaces the value typed into the block.",
  example: "5 USDC.",
  inputs: {
    token: pin.token({ label: "Token" }),
    value: pin.number({ label: "Override", optional: true }),
  },
  outputs: { amount: pin.amount({ label: "Amount" }) },
  config: z.object({
    value: z
      .string()
      .regex(/^\d+(\.\d+)?$/, "Use digits and a dot, for example 0.01.")
      .default("0"),
  }),
  run: ({ inputs, config }) => ({
    outputs: {
      amount: parseAmount(
        inputs.value === undefined ? config.value : numberToDecimal(inputs.value),
        inputs.token,
      ),
    },
  }),
});
