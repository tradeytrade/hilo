import type { NodeDefinition } from "@hilo/engine";
import { isExecPin, pinLabel, type GraphNode, type NodePins, type Pin } from "@hilo/graph";
import { nodeRegistry } from "@hilo/nodes";
import { z } from "zod";
import { newId } from "./ids";

type Config = GraphNode["config"];

/** Values for settings that have no default of their own. */
const REQUIRED_SETTINGS: Config = { walletId: "w0", name: "value" };

const ConfigSchema = z.record(z.string(), z.json());

/** A config that makes a freshly added block valid. */
export function defaultConfig(definition: NodeDefinition): Config {
  const plain = definition.config.safeParse({});
  const parsed = plain.success ? plain : definition.config.safeParse(REQUIRED_SETTINGS);
  return parsed.success ? ConfigSchema.parse(parsed.data) : {};
}

const EMPTY_PINS: NodePins = { inputs: {}, outputs: {} };
const pinsCache = new WeakMap<GraphNode, NodePins>();

/** The pins of a block. Falls back to its default settings while the current ones are invalid. */
export function pinsOf(node: GraphNode): NodePins {
  let pins = pinsCache.get(node);
  if (pins === undefined) {
    const definition = nodeRegistry.get(node.type);
    if (definition === undefined) {
      pins = EMPTY_PINS;
    } else {
      const config = definition.config.safeParse(node.config);
      pins = definition.pins(config.success ? config.data : defaultConfig(definition));
    }
    pinsCache.set(node, pins);
  }
  return pins;
}

/** A pin's name as shown on its block: plain exec pins read "In" and "Out". */
export function pinTitle(pinId: string, pin: Pin, side: "input" | "output"): string {
  return pinId === "exec" && pin.label === undefined
    ? side === "input"
      ? "In"
      : "Out"
    : pinLabel(pinId, pin);
}

/** A block's settings with defaults filled in. */
export function effectiveConfig(node: GraphNode): Config {
  const parsed = nodeRegistry.get(node.type)?.config.safeParse(node.config);
  return parsed?.success === true ? ConfigSchema.parse(parsed.data) : node.config;
}

/** A new block. One that names a wallet starts with `walletId`; "" leaves it to be chosen. */
export function createNode(
  type: string,
  position: { x: number; y: number },
  walletId?: string,
): GraphNode {
  const definition = nodeRegistry.get(type);
  if (definition === undefined) {
    throw new Error(`Unknown block type "${type}".`);
  }
  const defaults = defaultConfig(definition);
  const config =
    walletId !== undefined && "walletId" in defaults ? { ...defaults, walletId } : defaults;
  return { id: newId("n"), type, position, config, literals: {} };
}

export function titleOf(node: GraphNode): string {
  return nodeRegistry.get(node.type)?.title ?? node.type;
}

/** True for blocks that start a script. */
export function isTriggerNode(node: GraphNode): boolean {
  const { inputs, outputs } = pinsOf(node);
  return Object.values(outputs).some(isExecPin) && !Object.values(inputs).some(isExecPin);
}
