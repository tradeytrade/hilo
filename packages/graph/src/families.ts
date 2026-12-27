import { FAMILY_NAMES, findChain, type ChainFamily } from "./chains";
import type { Graph } from "./graph-schema";
import type { GraphIndex, ResolvedNode } from "./graph-index";
import { isExecPin, pinLabel } from "./pins";
import { FAMILY_PIN_TYPES, decodeValue, familyOfValue } from "./values";

/** Why a block belongs to a family, worded so it can be shown as is. */
interface Evidence {
  readonly family: ChainFamily;
  readonly nodeId: string;
  /** e.g. "Transfer › To is a Solana address". */
  readonly says: string;
  /** Default-network evidence yields to anything the block itself says. */
  readonly fromDefault: boolean;
}

/** The family of a wallet by its ID, for whoever knows the wallets (the editor). */
export type WalletFamily = (id: string) => ChainFamily | undefined;

export interface FamilyConflict {
  readonly nodeId: string;
  readonly pinId?: string;
  readonly message: string;
}

const WHAT: Readonly<Record<string, string>> = {
  wallet: "wallet",
  address: "address",
  chain: "network",
  token: "token",
  txHash: "transaction",
  amount: "amount",
  "list<wallet>": "wallet list",
  "list<address>": "address list",
  "list<token>": "token list",
  "list<amount>": "amount list",
};

function article(word: string): string {
  return /^[AEIOUaeiou]/.test(word) ? "an" : "a";
}

/** Union-find over block IDs. */
class Sets {
  private readonly parent = new Map<string, string>();
  find(id: string): string {
    const up = this.parent.get(id);
    if (up === undefined || up === id) {
      return id;
    }
    const root = this.find(up);
    this.parent.set(id, root);
    return root;
  }
  union(a: string, b: string): void {
    const [ra, rb] = [this.find(a), this.find(b)];
    if (ra !== rb) {
      this.parent.set(rb, ra);
    }
  }
}

/** The wallets a block's settings name: their IDs alone do not say which family they are. */
function configuredWallets(config: Readonly<Record<string, unknown>>): string[] {
  const { walletId, walletIds } = config;
  return [walletId, ...(Array.isArray(walletIds) ? (walletIds as unknown[]) : [])].filter(
    (id) => typeof id === "string",
  );
}

function evidenceOf(
  resolved: ResolvedNode,
  index: GraphIndex,
  graph: Graph,
  walletFamily: WalletFamily | undefined,
): Evidence[] {
  const { node, spec, pins } = resolved;
  const found: Evidence[] = [];
  const configured = spec.configFamily?.(resolved.config);
  if (configured !== undefined) {
    found.push({
      family: configured.family,
      nodeId: node.id,
      says: `${spec.title} › ${configured.setting} is ${FAMILY_NAMES[configured.family]}`,
      fromDefault: false,
    });
  }
  for (const id of configuredWallets(node.config)) {
    const family = walletFamily?.(id);
    if (family !== undefined) {
      found.push({
        family,
        nodeId: node.id,
        says: `${spec.title} uses ${article(FAMILY_NAMES[family])} ${FAMILY_NAMES[family]} wallet`,
        fromDefault: false,
      });
    }
  }
  for (const [pinId, pin] of Object.entries(pins.inputs)) {
    if (isExecPin(pin) || index.incoming(node.id, pinId).length > 0) {
      continue;
    }
    const literal = node.literals[pinId];
    if (literal !== undefined) {
      for (const type of [pin.type, ...pin.accepts]) {
        const decoded = decodeValue(type, literal);
        const family = decoded.ok ? familyOfValue(decoded.typed) : undefined;
        if (decoded.ok && family !== undefined) {
          const what = WHAT[decoded.typed.type] ?? decoded.typed.type;
          found.push({
            family,
            nodeId: node.id,
            says: `${spec.title} › ${pinLabel(pinId, pin)} is ${article(FAMILY_NAMES[family])} ${FAMILY_NAMES[family]} ${what}`,
            fromDefault: false,
          });
          break;
        }
      }
    } else if (pin.type === "chain") {
      // An unset Network input runs on the script's default network.
      const chain = findChain(graph.settings.chainDefault);
      if (chain !== undefined) {
        found.push({
          family: chain.family,
          nodeId: node.id,
          says: `the script's default network, ${chain.name}, is ${FAMILY_NAMES[chain.family]}`,
          fromDefault: true,
        });
      }
    }
  }
  return found;
}

/**
 * Keeps every block on one network family. A block's family comes from its settings, its values
 * and its unset Network input (the script's default network), and flows along wires that carry
 * family-bound values (wallets, addresses, networks, tokens, transactions, amounts). Blocks joined
 * that way must agree. Wires of numbers, text and booleans join nothing, so a script may use both
 * families in separate parts.
 */
export function findFamilyConflicts(
  graph: Graph,
  index: GraphIndex,
  walletFamily?: WalletFamily,
): FamilyConflict[] {
  const sets = new Sets();
  for (const edge of graph.edges) {
    const from = index.nodes.get(edge.from.node);
    const output = from?.pins.outputs[edge.from.pin];
    if (output !== undefined && !isExecPin(output) && FAMILY_PIN_TYPES.has(output.type)) {
      sets.union(edge.from.node, edge.to.node);
    }
  }

  // Strong evidence first, so a block's own values win over the default network.
  const evidence = [...index.nodes.values()]
    .flatMap((resolved) => evidenceOf(resolved, index, graph, walletFamily))
    .sort((a, b) => Number(a.fromDefault) - Number(b.fromDefault));

  const first = new Map<string, Evidence>();
  const conflicts: FamilyConflict[] = [];
  const reported = new Set<string>();
  for (const item of evidence) {
    const root = sets.find(item.nodeId);
    const established = first.get(root);
    if (established === undefined) {
      first.set(root, item);
      continue;
    }
    if (established.family === item.family || reported.has(item.nodeId)) {
      continue;
    }
    reported.add(item.nodeId);
    const sameBlock = established.nodeId === item.nodeId;
    const tail = item.fromDefault
      ? " Set this block's Network to a matching network, or change the script's default network."
      : sameBlock
        ? " A block works on one network family."
        : " Blocks wired together work on one network family.";
    const [lead, other] = item.fromDefault ? [established, item] : [item, established];
    conflicts.push({
      nodeId: item.nodeId,
      message: `${capitalize(lead.says)}, but ${sameBlock || item.fromDefault ? "" : "it is connected to a block where "}${other.says}.${tail}`,
    });
  }
  return conflicts;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
