import type { GraphIndex, ResolvedNode } from "./graph-index";
import { isExecPin } from "./pins";

type NodeSet = ReadonlySet<string>;

function union(...sets: readonly NodeSet[]): Set<string> {
  return new Set(sets.flatMap((set) => [...set]));
}

function intersection(sets: readonly NodeSet[]): Set<string> {
  const [first, ...rest] = sets;
  return new Set([...(first ?? [])].filter((id) => rest.every((set) => set.has(id))));
}

function execOutputs({ pins }: ResolvedNode): string[] {
  return Object.keys(pins.outputs).filter((pinId) => {
    const pin = pins.outputs[pinId];
    return pin !== undefined && isExecPin(pin);
  });
}

/**
 * For every reachable impure node, the nodes that have certainly run before it. A failing node ends
 * the run, so anything earlier on the path counts. Loop bodies may run zero times, so they never
 * count after the loop. Requires an acyclic exec graph.
 */
export function guaranteedBefore(
  index: GraphIndex,
  triggers: readonly ResolvedNode[],
): ReadonlyMap<string, NodeSet> {
  const mustRunMemo = new Map<string, NodeSet>();

  /** Nodes that certainly run once `id` is reached, including `id`. */
  const mustRun = (id: string | undefined): NodeSet => {
    const resolved = id === undefined ? undefined : index.nodes.get(id);
    if (id === undefined || resolved === undefined) {
      return new Set();
    }
    const known = mustRunMemo.get(id);
    if (known !== undefined) {
      return known;
    }
    const { flow } = resolved.spec;
    const from = (pinId: string): NodeSet => mustRun(index.execTarget(id, pinId));
    const chains = execOutputs(resolved).map(from);
    const after =
      flow.kind === "all"
        ? union(...chains)
        : flow.kind === "loop"
          ? from(flow.completed)
          : flow.kind === "bundle"
            ? intersection([union(from(flow.body), from(flow.completed)), from(flow.failed)])
            : intersection(chains);
    const result = union(new Set([id]), after);
    mustRunMemo.set(id, result);
    return result;
  };

  // Topological order of the exec graph, so every path into a node is known before the node.
  const order: ResolvedNode[] = [];
  const seen = new Set<string>();
  const visit = (id: string): void => {
    const resolved = index.nodes.get(id);
    if (seen.has(id) || resolved === undefined) {
      return;
    }
    seen.add(id);
    for (const target of index.execTargets(resolved)) {
      visit(target);
    }
    order.unshift(resolved);
  };
  for (const trigger of triggers) {
    visit(trigger.node.id);
  }

  const before = new Map<string, NodeSet>(
    triggers.map((trigger) => [trigger.node.id, new Set<string>()]),
  );
  for (const resolved of order) {
    const { id } = resolved.node;
    let known: NodeSet = union(before.get(id) ?? new Set(), new Set([id]));
    const { flow } = resolved.spec;
    for (const pinId of execOutputs(resolved)) {
      const target = index.execTarget(id, pinId);
      // A bundle that completed ran its whole body.
      const landed =
        flow.kind === "bundle" && pinId === flow.completed
          ? union(known, mustRun(index.execTarget(id, flow.body)))
          : known;
      if (target !== undefined) {
        const previous = before.get(target);
        before.set(target, previous === undefined ? landed : intersection([previous, landed]));
      }
      if (flow.kind === "all") {
        known = union(known, mustRun(target));
      }
    }
  }
  return before;
}
