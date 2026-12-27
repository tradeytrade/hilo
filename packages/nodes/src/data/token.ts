import { defineNode, HiloError } from "@hilo/engine";
import { AnyAddressSchema, addressFamily, pin } from "@hilo/graph";
import { z } from "zod";
import { chainOrDefault } from "../shared/values";
import { addressNetworkField, leftBehind } from "../shared/address-network";

export const tokenNode = defineNode({
  type: "data.token",
  title: "Token",
  category: "data",
  description:
    "A token by its address (an ERC-20 contract on EVM, a mint on Solana), or the native coin. Its symbol and decimals are read from the network.",
  example: "Paste the address of the token you want to buy.",
  configProblems: (config) =>
    config.address === ""
      ? [
          "Token › Address is required: paste the token's address (contract on EVM, mint on Solana), or choose the native coin.",
        ]
      : [],
  configFamily: (config) =>
    config.address === "" || config.address === "native"
      ? undefined
      : { family: addressFamily(config.address), setting: "Address" },
  inputs: { chain: pin.chain({ label: "Network", optional: true }) },
  outputs: { token: pin.token({ label: "Token" }) },
  // "" means "not chosen yet" (a template leaves it for you): reported, and the run is blocked.
  config: z.object({
    address: z.union([z.literal("native"), z.literal(""), AnyAddressSchema]).default("native"),
    addressNetwork: addressNetworkField("address"),
  }),
  configNetwork: (config) => config.addressNetwork,
  moveConfig: ({ address, addressNetwork }, move) => {
    if (address === "" || address === "native") {
      return {};
    }
    const moved = addressNetwork === undefined ? move.address(address) : undefined;
    return moved === undefined
      ? { addressNetwork: leftBehind(addressNetwork, move) }
      : { address: moved };
  },
  sideEffect: "read",
  run: async ({ inputs, config, ctx }) => {
    if (config.address === "") {
      throw new HiloError("node-failed", "Paste the token's address in the Token block.");
    }
    return {
      outputs: {
        token: await ctx.chain.tokenInfo(chainOrDefault(inputs.chain, ctx), config.address),
      },
    };
  },
});
