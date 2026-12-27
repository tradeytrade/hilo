import { TOKEN_AUTHORITIES, defineNode } from "@hilo/engine";
import { pin } from "@hilo/graph";
import { z } from "zod";
import { ONCHAIN_TIMEOUT_MS, chainOrDefault, confirmationsField } from "../shared/values";

export const revokeAuthorityNode = defineNode({
  type: "token.revokeAuthority",
  title: "Revoke Authority",
  category: "tokens",
  description:
    "Gives up powers over a Solana token for good: making more of it (mint), freezing holders (freeze) or changing its name and image (metadata).",
  example: "Make the supply of GOLD final before you share it.",
  inputs: {
    exec: pin.exec(),
    wallet: pin.wallet({ label: "Authority" }),
    token: pin.token({ label: "Token" }),
    chain: pin.chain({ label: "Network", optional: true }),
  },
  outputs: { exec: pin.exec(), txHash: pin.txHash({ label: "Tx hash" }) },
  config: z.object({
    mint: z.boolean().default(true),
    freeze: z.boolean().default(true),
    metadata: z.boolean().default(false),
    waitForConfirmations: confirmationsField,
  }),
  configProblems: (config) =>
    TOKEN_AUTHORITIES.some((kind) => config[kind])
      ? []
      : ["Revoke Authority has nothing to revoke: choose mint, freeze or metadata."],
  sideEffect: "onchain-write",
  offOnMainnet: true,
  timeoutMs: ONCHAIN_TIMEOUT_MS,
  run: async ({ inputs: { wallet, token, chain }, config, ctx }) => ({
    outputs: {
      txHash: await ctx.tokens.revokeAuthority({
        wallet,
        token,
        authorities: TOKEN_AUTHORITIES.filter((kind) => config[kind]),
        chain: chainOrDefault(chain, ctx),
        confirmations: config.waitForConfirmations,
      }),
    },
  }),
});
