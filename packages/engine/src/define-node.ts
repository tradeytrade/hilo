import {
  type ChainKey,
  type ConfigFamily,
  type ExecFlow,
  type ExecKeys,
  type NetworkKey,
  type NetworkMove,
  type NodeCatalog,
  type NodePins,
  type NodeSpec,
  type PinMap,
  type PinValues,
  type SideEffect,
  type TypedValue,
} from "@hilo/graph";
import type { z } from "zod";
import type { ExecutionContext } from "./capabilities";

/** Input or output values of a node whose pins depend on its config. */
export type DynamicValues = Readonly<Record<string, TypedValue["value"] | undefined>>;

export interface Outcome<Outputs, Exec extends string> {
  readonly outputs: Outputs;
  /** Exec output(s) to fire. Defaults to `exec` when the node has one. Empty ends the chain. */
  readonly next?: Exec | readonly Exec[];
  /** Loop nodes: the outputs of each iteration, fixed before the first one runs. */
  readonly iterations?: readonly Outputs[];
  /** Ends the whole run. */
  readonly stop?: { readonly status: "succeeded" | "failed"; readonly reason: string };
}

/** A node as the engine sees it: pins are checked at run time, so values are untyped here. */
export interface NodeDefinition extends NodeSpec {
  /** Per-step limit. `null` means no limit (e.g. Delay). */
  readonly timeoutMs: number | null;
  run(args: {
    readonly inputs: DynamicValues;
    readonly config: unknown;
    readonly ctx: ExecutionContext;
  }): Promise<Outcome<DynamicValues, string>>;
}

export const DEFAULT_NODE_TIMEOUT_MS = 60_000;

interface CommonOptions<C extends z.ZodType> {
  readonly type: string;
  readonly title: string;
  readonly category: string;
  readonly description: string;
  readonly example: string;
  readonly config: C;
  readonly sideEffect?: SideEffect;
  /** See `NodeSpec.setsVariables`. */
  readonly setsVariables?: boolean;
  /** See `NodeSpec.offOnMainnet`. */
  readonly offOnMainnet?: boolean;
  readonly flow?: ExecFlow;
  readonly timeoutMs?: number | null;
  /** Settings left for the user to fill in, as messages. See `NodeSpec.configProblems`. */
  readonly configProblems?: (config: z.output<C>) => readonly string[];
  /** The family the settings tie the block to. See `NodeSpec.configFamily`. */
  readonly configFamily?: (config: z.output<C>) => ConfigFamily | undefined;
  /** The network the settings choose. See `NodeSpec.configChain`. */
  readonly configChain?: (config: z.output<C>) => ChainKey | undefined;
  /** See `NodeSpec.configNetwork`. */
  readonly configNetwork?: (config: z.output<C>) => NetworkKey | undefined;
  /** See `NodeSpec.moveConfig`. */
  readonly moveConfig?: (config: z.output<C>, move: NetworkMove) => Partial<z.input<C>>;
}

type MaybePromise<T> = T | Promise<T>;

export interface NodeOptions<
  I extends PinMap,
  O extends PinMap,
  C extends z.ZodType,
> extends CommonOptions<C> {
  readonly inputs: I;
  readonly outputs: O;
  readonly run: (args: {
    readonly inputs: PinValues<I>;
    readonly config: z.output<C>;
    readonly ctx: ExecutionContext;
  }) => MaybePromise<Outcome<PinValues<O>, ExecKeys<O>>>;
}

export interface DynamicNodeOptions<C extends z.ZodType> extends CommonOptions<C> {
  readonly pins: (config: z.output<C>) => NodePins;
  readonly run: (args: {
    readonly inputs: DynamicValues;
    readonly config: z.output<C>;
    readonly ctx: ExecutionContext;
  }) => MaybePromise<Outcome<DynamicValues, string>>;
}

function common<C extends z.ZodType>(
  options: CommonOptions<C>,
): Omit<NodeDefinition, "pins" | "run"> {
  return {
    type: options.type,
    title: options.title,
    category: options.category,
    description: options.description,
    example: options.example,
    config: options.config,
    sideEffect: options.sideEffect ?? "none",
    ...(options.setsVariables === undefined ? {} : { setsVariables: options.setsVariables }),
    ...(options.offOnMainnet === undefined ? {} : { offOnMainnet: options.offOnMainnet }),
    flow: options.flow ?? { kind: "one" },
    timeoutMs: options.timeoutMs === undefined ? DEFAULT_NODE_TIMEOUT_MS : options.timeoutMs,
    ...(options.configProblems === undefined
      ? {}
      : {
          configProblems: (config: unknown) =>
            options.configProblems?.(options.config.parse(config)) ?? [],
        }),
    ...(options.configFamily === undefined
      ? {}
      : {
          configFamily: (config: unknown) => {
            const parsed = options.config.safeParse(config);
            return parsed.success ? options.configFamily?.(parsed.data) : undefined;
          },
        }),
    ...networkHooks(options),
  };
}

function networkHooks<C extends z.ZodType>({
  config: schema,
  configChain,
  configNetwork,
  moveConfig,
}: CommonOptions<C>): Pick<NodeDefinition, "configChain" | "configNetwork" | "moveConfig"> {
  return {
    ...(configChain === undefined
      ? {}
      : { configChain: (config: unknown) => configChain(schema.parse(config)) }),
    ...(configNetwork === undefined
      ? {}
      : { configNetwork: (config: unknown) => configNetwork(schema.parse(config)) }),
    ...(moveConfig === undefined
      ? {}
      : {
          moveConfig: (config: unknown, move: NetworkMove) =>
            // A config is JSON by construction: it is what the script file stores.
            moveConfig(schema.parse(config), move) as Record<
              string,
              z.core.util.JSONType | undefined
            >,
        }),
  };
}

/** Declares a node whose input, output and config types are inferred from its pins and schema. */
export function defineNode<I extends PinMap, O extends PinMap, C extends z.ZodType>(
  options: NodeOptions<I, O, C>,
): NodeDefinition {
  const pins: NodePins = { inputs: options.inputs, outputs: options.outputs };
  return {
    ...common(options),
    pins: () => pins,
    // The engine resolves inputs against these very pins, so they have the inferred shape.
    run: async ({ inputs, config, ctx }) =>
      await options.run({
        inputs: inputs as PinValues<I>,
        config: options.config.parse(config),
        ctx,
      }),
  };
}

/** Declares a node whose pins depend on its config, e.g. Sequence or Math. */
export function defineDynamicNode<C extends z.ZodType>(
  options: DynamicNodeOptions<C>,
): NodeDefinition {
  return {
    ...common(options),
    pins: (config) => options.pins(options.config.parse(config)),
    run: async ({ inputs, config, ctx }) =>
      options.run({ inputs, config: options.config.parse(config), ctx }),
  };
}

export interface NodeRegistry extends NodeCatalog {
  get(type: string): NodeDefinition | undefined;
  all(): readonly NodeDefinition[];
}

export function createRegistry(definitions: readonly NodeDefinition[]): NodeRegistry {
  const byType = new Map(definitions.map((definition) => [definition.type, definition]));
  if (byType.size !== definitions.length) {
    throw new Error("Two node definitions share the same type.");
  }
  return Object.freeze({
    get: (type: string) => byType.get(type),
    all: () => definitions,
  });
}
