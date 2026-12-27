import { defineNode } from "@hilo/engine";
import {
  AnyAddressSchema,
  addressFamily,
  pin,
  type AnyAddress,
  type ChainFamily,
} from "@hilo/graph";
import { z } from "zod";
import { addressNetworkField, leftBehind } from "../shared/address-network";
import { chainOrDefault } from "../shared/values";

function familyOf(addresses: readonly ("native" | AnyAddress)[]): ChainFamily | undefined {
  const address = addresses.find((each): each is AnyAddress => each !== "native");
  return address === undefined ? undefined : addressFamily(address);
}

export const tokenListNode = defineNode({
  type: "list.tokens",
  title: "Token List",
  category: "lists",
  description:
    "Several tokens by their addresses, one per line. Write native for the native coin. Symbols and decimals are read from the network.",
  example: "List the tokens to sell, then connect it to Sell Batch.",
  inputs: { chain: pin.chain({ label: "Network", optional: true }) },
  outputs: { tokens: pin.tokenList({ label: "Tokens" }) },
  config: z.object({
    addresses: z
      .array(z.union([z.literal("native"), AnyAddressSchema]))
      .max(100, "A Token List holds at most 100 tokens.")
      .default([]),
    addressNetwork: addressNetworkField("addresses"),
  }),
  configNetwork: (config) => config.addressNetwork,
  moveConfig: ({ addresses, addressNetwork }, move) => {
    const moved = addresses.map((address) =>
      address === "native"
        ? address
        : addressNetwork === undefined
          ? move.address(address)
          : undefined,
    );
    return moved.every((address) => address !== undefined)
      ? { addresses: moved }
      : { addressNetwork: leftBehind(addressNetwork, move) };
  },
  configProblems: ({ addresses }) =>
    addresses.length === 0
      ? ["Token List › Addresses is empty: paste at least one token address."]
      : [],
  configFamily: ({ addresses }) => {
    const family = familyOf(addresses);
    return family === undefined ? undefined : { family, setting: "Addresses" };
  },
  sideEffect: "read",
  run: async ({ inputs, config, ctx }) => {
    const chain = chainOrDefault(inputs.chain, ctx);
    const addresses = [...new Set(config.addresses)];
    return {
      outputs: {
        tokens: await Promise.all(addresses.map((each) => ctx.chain.tokenInfo(chain, each))),
      },
    };
  },
});
