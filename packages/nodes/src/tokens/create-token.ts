import {
  HiloError,
  defineDynamicNode,
  type CreateTokenRequest,
  type DynamicValues,
} from "@hilo/engine";
import { numberToDecimal, pin, type ChainRef, type PinMap, type WalletRef } from "@hilo/graph";
import { z } from "zod";
import { hint } from "../shared/hints";
import {
  ONCHAIN_TIMEOUT_MS,
  amountInput,
  chainOrDefault,
  confirmationsField,
  numberInput,
  requirePositive,
} from "../shared/values";

const IMAGE_NAME = /^([0-9a-f]{32}\.(png|jpg|gif|webp))?$/;

/** Shown only for a token without a launchpad, which decides all of this itself. */
const NATIVE = { provider: ["native"] } as const;

const CreateTokenConfig = z.object({
  provider: z
    .enum(["native", "pumpfun", "meteora"])
    .default("native")
    .meta(hint({ labels: { native: "No launchpad", pumpfun: "pump.fun", meteora: "Meteora" } })),
  dbcConfig: z
    .string()
    .trim()
    .max(44)
    .default("")
    .meta(hint({ title: "Configuration (optional)", when: { provider: ["meteora"] } })),
  graduateAt: z
    .number()
    .min(1, "Use at least 1 SOL.")
    .max(100_000)
    .default(85)
    .meta(hint({ title: "Graduates at (SOL)", when: { provider: ["meteora"], dbcConfig: [""] } })),
  standard: z
    .enum(["token-2022", "token"])
    .default("token-2022")
    .meta(
      hint({ when: NATIVE, labels: { "token-2022": "Token-2022", token: "SPL Token (classic)" } }),
    ),
  decimals: z
    .number()
    .int("Decimals must be a whole number.")
    .min(0)
    .max(9, "Use at most 9 decimals, like SOL.")
    .default(6)
    .meta(hint({ when: NATIVE })),
  revokeMint: z
    .boolean()
    .default(false)
    .meta(hint({ title: "Revoke mint authority", when: NATIVE })),
  revokeFreeze: z
    .boolean()
    .default(true)
    .meta(hint({ title: "No freeze authority", when: NATIVE })),
  revokeMetadata: z
    .boolean()
    .default(false)
    .meta(hint({ title: "Revoke metadata authority", when: NATIVE })),
  image: z
    .string()
    .regex(IMAGE_NAME, "Choose an image file.")
    .default("")
    .meta(hint({ control: "image" })),
  waitForConfirmations: confirmationsField,
});

function text(inputs: DynamicValues, name: string): string {
  const value = inputs[name];
  if (value !== undefined && typeof value !== "string") {
    throw new HiloError("bad-value", `Expected text in "${name}".`);
  }
  return value ?? "";
}

function optionsOf(
  config: z.infer<typeof CreateTokenConfig>,
  inputs: DynamicValues,
): CreateTokenRequest["options"] {
  if (config.provider !== "native") {
    const firstBuy = inputs.firstBuy === undefined ? undefined : amountInput(inputs, "firstBuy");
    if (firstBuy !== undefined) {
      requirePositive(firstBuy, "First buy");
      if (firstBuy.token.address !== "native") {
        throw new HiloError("bad-value", "First buy must be an amount of SOL.");
      }
    }
    return config.provider === "pumpfun"
      ? { provider: "pumpfun", firstBuy }
      : {
          provider: "meteora",
          firstBuy,
          config: config.dbcConfig,
          graduateAt: numberToDecimal(config.graduateAt),
        };
  }
  const { standard, decimals, revokeMint, revokeFreeze, revokeMetadata } = config;
  const supply = numberInput(inputs, "supply");
  if (supply < 0) {
    throw new HiloError("bad-value", "The supply cannot be negative.");
  }
  return {
    provider: "native",
    standard,
    decimals,
    supply: numberToDecimal(supply),
    revoke: [
      ...(revokeMint ? (["mint"] as const) : []),
      ...(revokeFreeze ? (["freeze"] as const) : []),
      ...(revokeMetadata ? (["metadata"] as const) : []),
    ],
  };
}

const INPUTS: PinMap = {
  exec: pin.exec(),
  wallet: pin.wallet({ label: "Creator" }),
  name: pin.string({ label: "Name" }),
  symbol: pin.string({ label: "Symbol" }),
  description: pin.string({ label: "Description", optional: true }),
  uri: pin.string({ label: "Metadata URI", optional: true }),
};

export const createTokenNode = defineDynamicNode({
  type: "token.create",
  title: "Create Token",
  category: "tokens",
  description:
    "Creates a Solana token with its name and image in one transaction. Without a launchpad, its supply goes to the creator; on pump.fun or Meteora it goes on sale, and First buy buys some for the creator before anyone else.",
  example: "Create 1,000,000 GOLD with a final supply.",
  config: CreateTokenConfig,
  configFamily: () => ({ family: "solana", setting: "Provider" }),
  pins: ({ provider }) => ({
    inputs: {
      ...INPUTS,
      ...(provider === "native"
        ? { supply: pin.number({ label: "Supply", defaultValue: 1_000_000 }) }
        : { firstBuy: pin.amount({ label: "First buy", optional: true }) }),
      chain: pin.chain({ label: "Network", optional: true }),
    },
    outputs: {
      exec: pin.exec(),
      token: pin.token({ label: "Token" }),
      received: pin.amount({ label: "You hold" }),
      txHash: pin.txHash({ label: "Tx hash" }),
    },
  }),
  sideEffect: "onchain-write",
  offOnMainnet: true,
  timeoutMs: ONCHAIN_TIMEOUT_MS,
  run: async ({ inputs, config, ctx }) => {
    const { tx, token, received } = await ctx.tokens.create({
      wallet: inputs.wallet as WalletRef,
      chain: chainOrDefault(inputs.chain as ChainRef | undefined, ctx),
      name: text(inputs, "name"),
      symbol: text(inputs, "symbol"),
      description: text(inputs, "description"),
      uri: text(inputs, "uri"),
      image: config.image,
      options: optionsOf(config, inputs),
      confirmations: config.waitForConfirmations,
    });
    return { outputs: { token, received, txHash: tx } };
  },
});
