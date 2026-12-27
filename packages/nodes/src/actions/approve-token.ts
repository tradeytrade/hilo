import { HiloError, defineNode } from "@hilo/engine";
import { pin, type Address } from "@hilo/graph";
import { z } from "zod";
import { ONCHAIN_TIMEOUT_MS, chainOrDefault, confirmationsField } from "../shared/values";

export const approveTokenNode = defineNode({
  type: "action.approveToken",
  title: "Approve Token",
  category: "actions",
  description:
    "Lets a contract spend an exact amount of a token. An amount of zero revokes the approval.",
  example: "Revoke an old approval by approving 0 USDC.",
  inputs: {
    exec: pin.exec(),
    owner: pin.wallet({ label: "Wallet" }),
    spender: pin.address({ label: "Spender" }),
    amount: pin.amount({ label: "Amount" }),
    chain: pin.chain({ label: "Network", optional: true }),
  },
  outputs: { exec: pin.exec(), txHash: pin.txHash({ label: "Tx hash" }) },
  config: z.object({ waitForConfirmations: confirmationsField }),
  sideEffect: "onchain-write",
  timeoutMs: ONCHAIN_TIMEOUT_MS,
  run: async ({ inputs: { owner, spender, amount, chain }, config, ctx }) => {
    if (amount.token.family === "solana" || !spender.startsWith("0x")) {
      throw new HiloError(
        "bad-value",
        "Approve Token is for EVM tokens. Solana has no approvals: the owner signs each transfer or swap.",
      );
    }
    if (amount.token.address === "native") {
      throw new HiloError("bad-value", "The native coin needs no approval. Use an ERC-20 token.");
    }
    const txHash = await ctx.chain.approve({
      owner,
      spender: spender as Address,
      amount,
      chain: chainOrDefault(chain, ctx),
      confirmations: config.waitForConfirmations,
    });
    return { outputs: { txHash } };
  },
});
