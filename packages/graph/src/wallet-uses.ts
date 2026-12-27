import { z } from "zod";
import type { Graph } from "./graph-schema";
import { WalletRefSchema } from "./values";

/** A wallet a script names: in a block's settings, or as a value typed into one of its inputs. */
export interface WalletUse {
  readonly nodeId: string;
  /** The input holding it; absent when a setting names it. */
  readonly pinId?: string;
  readonly walletId: string;
}

const OneOrMany = z.union([WalletRefSchema, z.array(WalletRefSchema)]);

/**
 * Every wallet a script names, by ID. Settings name wallets by `walletId` (Wallet) and `walletIds`
 * (For Each Wallet, Wallet List); inputs hold wallet values, alone or in lists.
 */
export function walletUses(graph: Graph): WalletUse[] {
  const uses: WalletUse[] = [];
  for (const node of graph.nodes) {
    const { walletId, walletIds } = node.config;
    for (const id of [walletId, ...(Array.isArray(walletIds) ? (walletIds as unknown[]) : [])]) {
      if (typeof id === "string" && id !== "") {
        uses.push({ nodeId: node.id, walletId: id });
      }
    }
    for (const [pinId, literal] of Object.entries(node.literals)) {
      const parsed = OneOrMany.safeParse(literal);
      if (parsed.success) {
        for (const wallet of [parsed.data].flat()) {
          uses.push({ nodeId: node.id, pinId, walletId: wallet.id });
        }
      }
    }
  }
  return uses;
}
