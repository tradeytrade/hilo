import { walletUses } from "./wallet-uses";
import { findChain, vaultOfChain, type VaultKind } from "./chains";
import { findFamilyConflicts, type WalletFamily } from "./families";
import { connectionKind, listHint } from "./compatibility";
import type { Graph, GraphEdge, GraphNode } from "./graph-schema";
import { guaranteedBefore } from "./guaranteed";
import { indexGraph, type GraphIndex, type ResolvedNode } from "./graph-index";
import { findForeignTokens } from "./move-network";
import { isPure, isTrigger, loopSettings, type NodeCatalog } from "./node-spec";
import { isExecPin, pinLabel } from "./pins";
import { decodeValue } from "./values";

export type IssueCode =
  | "duplicate-id"
  | "unknown-node-type"
  | "invalid-config"
  | "missing-node"
  | "missing-pin"
  | "incompatible-types"
  | "multiple-wires"
  | "no-trigger"
  | "exec-cycle"
  | "data-cycle"
  | "missing-input"
  | "invalid-literal"
  | "unreachable"
  | "maybe-unset"
  | "parallel-loop"
  | "bundle"
  | "duplicate-variable"
  | "mainnet-disabled"
  | "mainnet-off"
  | "other-vault"
  | "mixed-families"
  | "other-network"
  | "archived-wallet"
  | "unknown-wallet";

export interface GraphIssue {
  readonly severity: "error" | "warning";
  readonly code: IssueCode;
  readonly message: string;
  readonly nodeId?: string;
  readonly pinId?: string;
  readonly edgeId?: string;
  /** The wallet it is about: an archived one can be restored from the issue (ADR-0025). */
  readonly walletId?: string;
}

export interface ValidateOptions {
  /** Finds wallets of the wrong family that blocks name by ID; without it they go unnoticed. */
  readonly walletFamily?: WalletFamily;
  /** The label of an archived wallet by its ID, so blocks that still name one are reported. */
  readonly archivedWallet?: (id: string) => string | undefined;
  /**
   * Whether no wallet has this ID, not even a removed one: after the development vault was reset,
   * or in a script from another vault. Only when the caller knows every wallet.
   */
  readonly unknownWallet?: (id: string) => boolean;
  /** The vault a wallet comes from; without it, wallets of the wrong vault go unnoticed. */
  readonly walletVault?: (id: string) => VaultKind | undefined;
  readonly mode?: "simulation" | "fork" | "testnet" | "mainnet";
  readonly mainnetEnabled?: boolean;
}

/** Checks a graph and explains every problem in plain words. Errors block a run. */
export function validateGraph(
  graph: Graph,
  catalog: NodeCatalog,
  options: ValidateOptions = {},
): GraphIssue[] {
  const issues: GraphIssue[] = [];
  const add = (issue: GraphIssue): void => {
    issues.push(issue);
  };

  checkUniqueIds(graph, add);
  const index = indexGraph(graph, catalog);
  for (const problem of index.problems) {
    add({ severity: "error", ...problem });
  }
  for (const edge of graph.edges) {
    checkEdge(edge, index, add);
  }
  checkWireCounts(index, add);

  const triggers = [...index.nodes.values()].filter((node) => isTrigger(node.pins));
  if (triggers.length === 0) {
    add({
      severity: "error",
      code: "no-trigger",
      message: "The script has no trigger. Add one, such as On Run, so it knows when to start.",
    });
  }

  const execCycle = findCycle(index, "exec");
  if (execCycle !== undefined) {
    add({
      severity: "error",
      code: "exec-cycle",
      nodeId: execCycle.node.id,
      message: `${execCycle.spec.title}: its execution wires lead back to itself. Use Repeat N or For Each to loop.`,
    });
  }
  const dataCycle = findCycle(index, "data");
  if (dataCycle !== undefined) {
    add({
      severity: "error",
      code: "data-cycle",
      nodeId: dataCycle.node.id,
      message: `${dataCycle.spec.title}: its value depends on itself. Remove one of the data wires in the loop.`,
    });
  }

  const reachable = reachableNodes(triggers, index);
  for (const resolved of index.nodes.values()) {
    checkInputs(resolved, index, reachable.has(resolved.node.id), add);
    for (const message of resolved.spec.configProblems?.(resolved.config) ?? []) {
      add({
        severity: reachable.has(resolved.node.id) ? "error" : "warning",
        code: "missing-input",
        nodeId: resolved.node.id,
        message,
      });
    }
    if (!isPure(resolved.pins) && !reachable.has(resolved.node.id)) {
      add({
        severity: "warning",
        code: "unreachable",
        nodeId: resolved.node.id,
        message: `${resolved.spec.title} will never run: no execution wire reaches it from a trigger.`,
      });
    }
  }

  if (execCycle === undefined && dataCycle === undefined) {
    checkMaybeUnset(index, triggers, reachable, add);
    checkParallelLoops(index, reachable, add);
    checkBundles(index, reachable, add);
  }
  for (const conflict of findFamilyConflicts(graph, index, options.walletFamily)) {
    add({
      severity: reachable.has(conflict.nodeId) ? "error" : "warning",
      code: "mixed-families",
      ...conflict,
    });
  }
  for (const token of findForeignTokens(graph, index)) {
    add({
      severity: reachable.has(token.nodeId) ? "error" : "warning",
      code: "other-network",
      ...token,
    });
  }
  for (const use of walletUses(graph)) {
    const label = options.archivedWallet?.(use.walletId);
    const spec = index.nodes.get(use.nodeId)?.spec;
    if (label !== undefined && spec !== undefined) {
      add({
        severity: reachable.has(use.nodeId) ? "error" : "warning",
        code: "archived-wallet",
        nodeId: use.nodeId,
        ...(use.pinId === undefined ? {} : { pinId: use.pinId }),
        walletId: use.walletId,
        message: `${spec.title}: ${label} was removed from Hilo. Restore it to use it again, or choose another wallet.`,
      });
    } else if (spec !== undefined && options.unknownWallet?.(use.walletId) === true) {
      add({
        severity: reachable.has(use.nodeId) ? "error" : "warning",
        code: "unknown-wallet",
        nodeId: use.nodeId,
        ...(use.pinId === undefined ? {} : { pinId: use.pinId }),
        walletId: use.walletId,
        message: `${spec.title}: this wallet is not in Hilo (the development vault was reset, or the script comes from another vault). Choose another wallet.`,
      });
    } else if (spec !== undefined) {
      const vault = options.walletVault?.(use.walletId);
      const needed = vaultOfChain(graph.settings.chainDefault);
      if (vault !== undefined && needed !== undefined && vault !== needed) {
        add({
          severity: reachable.has(use.nodeId) ? "error" : "warning",
          code: "other-vault",
          nodeId: use.nodeId,
          ...(use.pinId === undefined ? {} : { pinId: use.pinId }),
          walletId: use.walletId,
          message: `${spec.title}: this is a ${vault} wallet, and the script runs on ${findChain(graph.settings.chainDefault)?.name ?? "another network"}${needed === "mainnet" ? " mainnet" : ""}. Choose a ${needed} wallet.`,
        });
      }
    }
  }
  if (vaultOfChain(graph.settings.chainDefault) === "mainnet") {
    for (const { node, spec } of index.nodes.values()) {
      if (spec.offOnMainnet === true) {
        add({
          severity: reachable.has(node.id) ? "error" : "warning",
          code: "mainnet-off",
          nodeId: node.id,
          message: offOnMainnet(spec.title),
        });
      }
    }
  }
  checkMainnet(graph, options, add);
  return issues;
}

/** Why a block does not run on mainnet, for validation and for the runner. */
export function offOnMainnet(title: string): string {
  return `${title} is off on mainnet in this version of Hilo: what it does is public and cannot be undone. Use a fork or a testnet.`;
}

function article(type: string): string {
  return `${/^[aeiou]/.test(type) ? "an" : "a"} ${type}`;
}

type Add = (issue: GraphIssue) => void;

function checkUniqueIds(graph: Graph, add: Add): void {
  const report = (ids: readonly string[], what: string): void => {
    for (const id of new Set(ids.filter((value, i) => ids.indexOf(value) !== i))) {
      add({
        severity: "error",
        code: "duplicate-id",
        message: `Two ${what} share the ID "${id}".`,
      });
    }
  };
  report(
    graph.nodes.map((node) => node.id),
    "blocks",
  );
  report(
    graph.edges.map((edge) => edge.id),
    "wires",
  );
  const names = graph.variables.map((variable) => variable.name);
  for (const name of new Set(names.filter((value, i) => names.indexOf(value) !== i))) {
    add({
      severity: "error",
      code: "duplicate-variable",
      message: `The variable "${name}" is declared twice.`,
    });
  }
}

function checkEdge(edge: GraphEdge, index: GraphIndex, add: Add): void {
  const from = index.nodes.get(edge.from.node);
  const to = index.nodes.get(edge.to.node);
  for (const [end, id] of [
    ["starts", edge.from.node],
    ["ends", edge.to.node],
  ] as const) {
    if (!index.allNodeIds.has(id)) {
      add({
        severity: "error",
        code: "missing-node",
        edgeId: edge.id,
        message: `A wire ${end} at a block that no longer exists. Delete the wire.`,
      });
    }
  }
  if (from === undefined || to === undefined) {
    return; // the endpoint is missing or its node type/config is already reported
  }
  const output = from.pins.outputs[edge.from.pin];
  const input = to.pins.inputs[edge.to.pin];
  if (output === undefined || input === undefined) {
    const [owner, pinId, side] =
      output === undefined
        ? ([from, edge.from.pin, "output"] as const)
        : ([to, edge.to.pin, "input"] as const);
    add({
      severity: "error",
      code: "missing-pin",
      nodeId: owner.node.id,
      pinId,
      edgeId: edge.id,
      message: `${owner.spec.title} has no ${side} called "${pinId}". Delete the wire and reconnect it.`,
    });
    return;
  }
  const accepts = isExecPin(input) ? [] : input.accepts;
  if (connectionKind(output.type, input.type, accepts) === "incompatible") {
    add({
      severity: "error",
      code: "incompatible-types",
      nodeId: to.node.id,
      pinId: edge.to.pin,
      edgeId: edge.id,
      message: `${to.spec.title} › ${pinLabel(edge.to.pin, input)} expects ${input.type}, but the wire from ${from.spec.title} carries ${output.type}.${listHint(output.type, input.type)}`,
    });
  }
}

function checkWireCounts(index: GraphIndex, add: Add): void {
  for (const { node, spec, pins } of index.nodes.values()) {
    for (const [pinId, pin] of Object.entries(pins.outputs)) {
      if (isExecPin(pin) && index.outgoing(node.id, pinId).length > 1) {
        add({
          severity: "error",
          code: "multiple-wires",
          nodeId: node.id,
          pinId,
          message: `${spec.title} › ${pinLabel(pinId, pin)} has more than one execution wire. Use Sequence to run several chains.`,
        });
      }
    }
    for (const [pinId, pin] of Object.entries(pins.inputs)) {
      if (!isExecPin(pin) && index.incoming(node.id, pinId).length > 1) {
        add({
          severity: "error",
          code: "multiple-wires",
          nodeId: node.id,
          pinId,
          message: `${spec.title} › ${pinLabel(pinId, pin)} has more than one wire. A data input takes only one.`,
        });
      }
    }
  }
}

function checkInputs(
  { node, spec, pins }: ResolvedNode,
  index: GraphIndex,
  reachable: boolean,
  add: Add,
): void {
  // A block that never runs should not block the script, only warn.
  const severity = reachable ? "error" : "warning";
  for (const [pinId, pin] of Object.entries(pins.inputs)) {
    if (isExecPin(pin) || index.incoming(node.id, pinId).length > 0) {
      continue;
    }
    const label = `${spec.title} › ${pinLabel(pinId, pin)}`;
    const literal = node.literals[pinId];
    if (literal !== undefined) {
      const decoded = [pin.type, ...pin.accepts].map((type) => decodeValue(type, literal));
      const failure = decoded[0];
      if (!decoded.some((result) => result.ok) && failure?.ok === false) {
        add({
          severity,
          code: "invalid-literal",
          nodeId: node.id,
          pinId,
          message: `${label}: the value is not valid. ${failure.message}`,
        });
      }
    } else if (!pin.optional && pin.defaultValue === undefined) {
      add({
        severity,
        code: "missing-input",
        nodeId: node.id,
        pinId,
        message: `${label} is required: connect ${article(pin.type)} or set a value.`,
      });
    }
  }
}

/** Blocks that can take part in a run: the exec chains of every trigger plus the pure nodes they pull. */
function reachableNodes(triggers: readonly ResolvedNode[], index: GraphIndex): Set<string> {
  const seen = new Set<string>();
  const stack = triggers.map((trigger) => trigger.node.id);
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    const resolved = index.nodes.get(id);
    if (seen.has(id) || resolved === undefined) {
      continue;
    }
    seen.add(id);
    stack.push(...index.execTargets(resolved));
    for (const source of index.dataSources(resolved)) {
      const producer = index.nodes.get(source);
      if (producer !== undefined && isPure(producer.pins)) {
        stack.push(source);
      }
    }
  }
  return seen;
}

/** The first node found on a cycle of exec wires, or of pure data dependencies. */
function findCycle(index: GraphIndex, kind: "exec" | "data"): ResolvedNode | undefined {
  const state = new Map<string, "open" | "done">();
  const next = (resolved: ResolvedNode): readonly string[] =>
    kind === "exec"
      ? index.execTargets(resolved)
      : index.dataSources(resolved).filter((id) => {
          const producer = index.nodes.get(id);
          return producer !== undefined && isPure(producer.pins);
        });

  const visit = (resolved: ResolvedNode): ResolvedNode | undefined => {
    state.set(resolved.node.id, "open");
    for (const id of next(resolved)) {
      const target = index.nodes.get(id);
      if (target === undefined || state.get(id) === "done") {
        continue;
      }
      const found = state.get(id) === "open" ? target : visit(target);
      if (found !== undefined) {
        return found;
      }
    }
    state.set(resolved.node.id, "done");
    return undefined;
  };

  for (const resolved of index.nodes.values()) {
    if (state.has(resolved.node.id) || (kind === "data" && !isPure(resolved.pins))) {
      continue;
    }
    const found = visit(resolved);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/** Impure nodes whose latched outputs a node reads, directly or through pure nodes. */
function impureSources(resolved: ResolvedNode, index: GraphIndex): Set<string> {
  const result = new Set<string>();
  const seen = new Set<string>();
  const stack = [...index.dataSources(resolved)];
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    const producer = index.nodes.get(id);
    if (seen.has(id) || producer === undefined) {
      continue;
    }
    seen.add(id);
    if (isPure(producer.pins)) {
      stack.push(...index.dataSources(producer));
    } else {
      result.add(id);
    }
  }
  return result;
}

function checkMaybeUnset(
  index: GraphIndex,
  triggers: readonly ResolvedNode[],
  reachable: ReadonlySet<string>,
  add: Add,
): void {
  const before = guaranteedBefore(index, triggers);
  for (const resolved of index.nodes.values()) {
    if (isPure(resolved.pins) || !reachable.has(resolved.node.id)) {
      continue;
    }
    for (const sourceId of impureSources(resolved, index)) {
      if (before.get(resolved.node.id)?.has(sourceId) !== true) {
        const source = index.nodes.get(sourceId);
        add({
          severity: "warning",
          code: "maybe-unset",
          nodeId: resolved.node.id,
          message: `${resolved.spec.title} uses a value from ${source?.spec.title ?? sourceId}, which may not have run yet at that point.`,
        });
      }
    }
  }
}

/** Every block an execution wire reaches from `start`, including it. */
function chainFrom(start: string | undefined, index: GraphIndex): Set<string> {
  const seen = new Set<string>();
  const stack = start === undefined ? [] : [start];
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    const resolved = index.nodes.get(id);
    if (resolved !== undefined && !seen.has(id)) {
      seen.add(id);
      stack.push(...index.execTargets(resolved));
    }
  }
  return seen;
}

/** Items of a parallel loop cannot share values: the result would depend on which ends first. */
function checkParallelLoops(index: GraphIndex, reachable: ReadonlySet<string>, add: Add): void {
  for (const loop of index.nodes.values()) {
    const { flow, title } = loop.spec;
    if (
      flow.kind !== "loop" ||
      !reachable.has(loop.node.id) ||
      loopSettings(flow, loop.config).atOnce === 1
    ) {
      continue;
    }
    const body = chainFrom(index.execTarget(loop.node.id, flow.body), index);
    for (const resolved of index.nodes.values()) {
      const { id } = resolved.node;
      if (body.has(id)) {
        if (resolved.spec.setsVariables === true) {
          add({
            severity: "error",
            code: "parallel-loop",
            nodeId: id,
            message: `${resolved.spec.title} cannot run inside a parallel ${title}: the items run at the same time, so the last one to finish would win. Set ${title} to one by one.`,
          });
        }
        continue;
      }
      if (isPure(resolved.pins) || !reachable.has(id)) {
        continue;
      }
      for (const sourceId of impureSources(resolved, index)) {
        if (body.has(sourceId)) {
          add({
            severity: "error",
            code: "parallel-loop",
            nodeId: id,
            message: `${resolved.spec.title} uses a value from ${index.nodes.get(sourceId)?.spec.title ?? sourceId}, which runs inside a parallel ${title}. Each item keeps its own values, so they cannot be used outside the loop.`,
          });
        }
      }
    }
  }
}

/**
 * A bundle's body runs twice, and its transactions exist only once all of them landed: nothing in it
 * may act on the outside on its own, or use what another of its transactions brings (ADR-0023 §9).
 */
function checkBundles(index: GraphIndex, reachable: ReadonlySet<string>, add: Add): void {
  for (const bundle of index.nodes.values()) {
    const { flow, title } = bundle.spec;
    if (flow.kind !== "bundle" || !reachable.has(bundle.node.id)) {
      continue;
    }
    const body = chainFrom(index.execTarget(bundle.node.id, flow.body), index);
    for (const id of body) {
      const resolved = index.nodes.get(id);
      if (resolved === undefined) {
        continue;
      }
      const { spec } = resolved;
      const refuse = (message: string): void => {
        add({ severity: "error", code: "bundle", nodeId: id, message });
      };
      if (spec.flow.kind === "bundle") {
        refuse(`${title} cannot be inside another ${title}.`);
      } else if (spec.sideEffect === "external" || spec.setsVariables === true) {
        refuse(
          `${spec.title} cannot run inside ${title}, which only collects transactions. Put it before ${title}, or after Completed.`,
        );
      }
      for (const sourceId of impureSources(resolved, index)) {
        const source = index.nodes.get(sourceId);
        if (body.has(sourceId) && source?.spec.sideEffect === "onchain-write") {
          refuse(
            `${spec.title} uses a result of ${source.spec.title}, but inside ${title} nothing has happened yet. Use the result after Completed.`,
          );
        }
      }
    }
  }
}

function usesMainnet(node: GraphNode): boolean {
  return [...Object.values(node.config), ...Object.values(node.literals)].some((value) => {
    const key =
      typeof value === "object" && value !== null && !Array.isArray(value) ? value.key : value;
    return typeof key === "string" && findChain(key)?.network === "mainnet";
  });
}

function checkMainnet(graph: Graph, options: ValidateOptions, add: Add): void {
  if (options.mode !== "mainnet" || options.mainnetEnabled === true) {
    return;
  }
  const node = graph.nodes.find(usesMainnet);
  add({
    severity: "error",
    code: "mainnet-disabled",
    message: "Mainnet is locked. Set HILO_ENABLE_MAINNET=true in .env to unlock it.",
    ...(node === undefined ? {} : { nodeId: node.id }),
  });
}
