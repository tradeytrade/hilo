import { connectionKind, isExecPin, isPure, listHint, type Graph, type Pin } from "@hilo/graph";
import { pinTitle, pinsOf, titleOf } from "./node-types";

export interface PinRef {
  readonly node: string;
  readonly pin: string;
}

export type ConnectionCheck =
  | { readonly ok: true; readonly converts: boolean }
  | { readonly ok: false; readonly reason: string };

function describe(pin: Pin): string {
  if (isExecPin(pin)) {
    return "an execution wire";
  }
  return `${/^[aeiou]/.test(pin.type) ? "an" : "a"} ${pin.type}`;
}

const no = (reason: string): ConnectionCheck => ({ ok: false, reason });

function findNode(graph: Graph, id: string): Graph["nodes"][number] | undefined {
  return graph.nodes.find((node) => node.id === id);
}

/** Type rule only, shared by the canvas (dimming) and the quick-add filter. */
export function pinsMatch(output: Pin, input: Pin): "same" | "convert" | "incompatible" {
  return connectionKind(output.type, input.type, isExecPin(input) ? [] : input.accepts);
}

/** Whether `to` can be reached from `from` by following exec wires, or pure data wires. */
function reaches(graph: Graph, from: string, to: string, kind: "exec" | "data"): boolean {
  const next = new Map<string, string[]>();
  for (const edge of graph.edges) {
    const source = findNode(graph, edge.from.node);
    const pin = source && pinsOf(source).outputs[edge.from.pin];
    if (source === undefined || pin === undefined) {
      continue;
    }
    const follows = kind === "exec" ? isExecPin(pin) : !isExecPin(pin) && isPure(pinsOf(source));
    if (follows) {
      next.set(edge.from.node, [...(next.get(edge.from.node) ?? []), edge.to.node]);
    }
  }
  const seen = new Set<string>();
  const stack = [from];
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    if (id === to) {
      return true;
    }
    if (!seen.has(id)) {
      seen.add(id);
      stack.push(...(next.get(id) ?? []));
    }
  }
  return false;
}

/** Whether a wire may go from an output to an input, and why not. */
export function checkConnection(graph: Graph, from: PinRef, to: PinRef): ConnectionCheck {
  const source = findNode(graph, from.node);
  const target = findNode(graph, to.node);
  const output = source && pinsOf(source).outputs[from.pin];
  const input = target && pinsOf(target).inputs[to.pin];
  if (source === undefined || target === undefined || !output || !input) {
    return no("That pin no longer exists.");
  }
  if (source === target) {
    return no("A block cannot connect to itself.");
  }
  const match = pinsMatch(output, input);
  if (match === "incompatible") {
    return no(
      `${titleOf(target)} › ${pinTitle(to.pin, input, "input")} takes ${describe(input)}, but ${titleOf(source)} › ${pinTitle(from.pin, output, "output")} gives ${describe(output)}.${listHint(output.type, input.type)}`,
    );
  }
  const exec = isExecPin(output);
  if (exec && reaches(graph, target.id, source.id, "exec")) {
    return no("That wire would loop back. Use Repeat N or For Each to loop.");
  }
  if (
    !exec &&
    isPure(pinsOf(target)) &&
    isPure(pinsOf(source)) &&
    reaches(graph, target.id, source.id, "data")
  ) {
    return no("That value would depend on itself.");
  }
  return { ok: true, converts: match === "convert" };
}
