import { defineNode } from "@hilo/engine";
import { CHAIN_KEYS, chainRef, networkOfChain, pin, requireChain } from "@hilo/graph";
import { z } from "zod";

export const chainNode = defineNode({
  type: "data.chain",
  title: "Chain",
  category: "data",
  description: "A network.",
  example: "Base Sepolia, connected to the Network input of a Transfer.",
  inputs: {},
  outputs: { chain: pin.chain({ label: "Network" }) },
  config: z.object({ chain: z.enum(CHAIN_KEYS).default("base-sepolia") }),
  configFamily: (config) => ({ family: requireChain(config.chain).family, setting: "Network" }),
  configChain: (config) => config.chain,
  moveConfig: ({ chain }, move) =>
    networkOfChain(chain)?.key === move.from ? { chain: move.to } : {},
  run: ({ config }) => ({ outputs: { chain: chainRef(config.chain) } }),
});
