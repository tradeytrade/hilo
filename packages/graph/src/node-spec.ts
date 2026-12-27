import type { z } from "zod";
import type { ChainFamily, ChainKey } from "./chains";
import type { NetworkKey } from "./networks";
import { isExecPin, type PinMap } from "./pins";
import type { AnyAddress } from "./values";

export type SideEffect = "none" | "read" | "onchain-write" | "external";

/**
 * How a node fires its exec outputs. Validation needs this to know what surely ran before.
 * - `one`: exactly one of them (the default)
 * - `all`: every one, in declaration order (Sequence)
 * - `loop`: `body` once per iteration, then `completed`
 * - `bundle`: `body` once, its transactions collected and sent together, then `completed` or `failed`
 */
export type ExecFlow = { readonly kind: "one" } | { readonly kind: "all" } | LoopFlow | BundleFlow;

/**
 * The body runs twice (ADR-0023 §9): first to collect its transactions, without sending any, and
 * again after they landed, to read their real results. If they did not land, only `failed` runs.
 */
export interface BundleFlow {
  readonly kind: "bundle";
  readonly body: string;
  readonly completed: string;
  readonly failed: string;
}

export interface LoopFlow {
  readonly kind: "loop";
  readonly body: string;
  readonly completed: string;
  /** How the body runs, read from the block's settings. One by one, stopping on failure, if absent. */
  readonly settings?: (config: unknown) => LoopSettings;
  /** Number outputs holding how many items succeeded and failed, once the loop ends. */
  readonly counts?: { readonly succeeded: string; readonly failed: string };
}

export interface LoopSettings {
  /** Items running at the same time. More than 1 gives each item its own values (ADR-0023 §7). */
  readonly atOnce: number;
  readonly onFailure: "stop" | "continue";
}

export const ONE_BY_ONE: LoopSettings = { atOnce: 1, onFailure: "stop" };

export function loopSettings(flow: LoopFlow, config: unknown): LoopSettings {
  return flow.settings?.(config) ?? ONE_BY_ONE;
}

export interface NodePins {
  readonly inputs: PinMap;
  readonly outputs: PinMap;
}

/** Everything about a node type except how it runs. Drives the UI, validation and docs. */
export interface NodeSpec {
  readonly type: string;
  readonly title: string;
  readonly category: string;
  readonly description: string;
  readonly example: string;
  readonly sideEffect: SideEffect;
  /** Sets variables, so it cannot run inside a parallel loop. */
  readonly setsVariables?: boolean;
  /** Not offered on mainnet in this version (ADR-0028 §B5). */
  readonly offOnMainnet?: boolean;
  readonly flow: ExecFlow;
  readonly config: z.ZodType;
  /** Pins for a given (already validated) config. Most nodes ignore the config. */
  readonly pins: (config: unknown) => NodePins;
  /**
   * Settings left for the user to fill in, as messages (e.g. a Token block with no address yet).
   * Reported like a missing input: an error when the block can run.
   */
  readonly configProblems?: (config: unknown) => readonly string[];
  /**
   * The network family a block's settings tie it to, and the setting's label (e.g. a Token whose
   * address is a Solana mint). Validation keeps wired blocks on one family (ADR-0022).
   */
  readonly configFamily?: (config: unknown) => ConfigFamily | undefined;
  /** The network the settings choose (the Chain block). */
  readonly configChain?: (config: unknown) => ChainKey | undefined;
  /** The network an address in the settings was left behind on. See `moveToChain`. */
  readonly configNetwork?: (config: unknown) => NetworkKey | undefined;
  /** The settings to change when the script moves to another network. */
  readonly moveConfig?: (
    config: unknown,
    move: NetworkMove,
  ) => Readonly<Record<string, z.core.util.JSONType | undefined>>;
}

/** A script moving to another network, or to another version of its own. */
export interface NetworkMove {
  readonly from: NetworkKey;
  readonly to: ChainKey;
  readonly toNetwork: NetworkKey;
  /** The address there of the old network's default stablecoin; undefined for any other token. */
  readonly address: (address: AnyAddress | "native") => AnyAddress | "native" | undefined;
}

export interface ConfigFamily {
  readonly family: ChainFamily;
  readonly setting: string;
}

/** Looks node types up. Returns `undefined` for unknown types. */
export interface NodeCatalog {
  get(type: string): NodeSpec | undefined;
}

export function isPure(pins: NodePins): boolean {
  return ![...Object.values(pins.inputs), ...Object.values(pins.outputs)].some(isExecPin);
}

/** A trigger starts a script: it has exec outputs and no exec input. */
export function isTrigger(pins: NodePins): boolean {
  return Object.values(pins.outputs).some(isExecPin) && !Object.values(pins.inputs).some(isExecPin);
}
