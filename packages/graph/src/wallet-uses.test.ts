import { describe, expect, it } from "vitest";
import { GraphSchema } from "./graph-schema";
import { walletUses } from "./wallet-uses";

const wallet = (id: string) => ({
  family: "solana",
  id,
  address: "5vftMkHL72JaJG6ExQfGAsT2uGVHpRR7oTNUPMs68Y2N",
  label: id,
});

describe("walletUses", () => {
  it("finds wallets in settings, in inputs and in lists", () => {
    const graph = GraphSchema.parse({
      schemaVersion: 1,
      id: "g",
      name: "g",
      settings: {},
      edges: [],
      nodes: [
        { id: "pick", type: "wallet.select", position: { x: 0, y: 0 }, config: { walletId: "a" } },
        {
          id: "loop",
          type: "flow.forEachWallet",
          position: { x: 0, y: 0 },
          config: { walletIds: ["b", "c"] },
        },
        {
          id: "pay",
          type: "action.transfer",
          position: { x: 0, y: 0 },
          literals: { to: wallet("d") },
        },
        {
          id: "list",
          type: "list.make",
          position: { x: 0, y: 0 },
          literals: { items: [wallet("e")], note: "not a wallet" },
        },
      ],
    });
    expect(walletUses(graph)).toEqual([
      { nodeId: "pick", walletId: "a" },
      { nodeId: "loop", walletId: "b" },
      { nodeId: "loop", walletId: "c" },
      { nodeId: "pay", pinId: "to", walletId: "d" },
      { nodeId: "list", pinId: "items", walletId: "e" },
    ]);
  });
});
