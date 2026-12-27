import {
  ONE_BY_ONE,
  chainRef,
  convertValue,
  indexGraph,
  isExecPin,
  isPure,
  isTrigger,
  loopSettings,
  pinLabel,
  validateGraph,
  type BundleFlow,
  type Graph,
  type GraphIndex,
  type GraphIssue,
  type LoopFlow,
  type ResolvedNode,
  type TypedValue,
} from "@hilo/graph";
import type {
  BundlePart,
  CapabilityHost,
  ExecutionContext,
  StepHandle,
  VariableStore,
} from "./capabilities";
import { SystemClock, throwIfAborted, type Clock } from "./clock";
import type { NodeDefinition, NodeRegistry, Outcome, DynamicValues } from "./define-node";
import { HiloError, toHiloError, type HiloErrorCode } from "./errors";
import type { ErrorInfo, RunEvent, RunEventBody, RunStatus, StepValues } from "./events";
import { InMemoryJournal, type Journal, type StepResult } from "./journal";
import type { KillSwitch } from "./kill-switch";
import type { ExecutionMode } from "./modes";
import { Scope } from "./scope";
import { StepTimer } from "./step-timer";
import {
  checkOutputs,
  dataPins,
  decodeForPin,
  decodeValues,
  encodeValues,
  plainValues,
  type TypedValues,
} from "./step-values";

export const DEFAULT_STEP_BUDGET = 10_000;

export interface RetryPolicy {
  /** Total tries, including the first. */
  readonly attempts: number;
  readonly baseDelayMs: number;
}

export interface RunOptions {
  readonly runId: string;
  readonly graph: Graph;
  readonly registry: NodeRegistry;
  readonly triggerId: string;
  readonly mode: ExecutionMode;
  readonly host: CapabilityHost;
  readonly mainnetEnabled?: boolean;
  /** Pass the journal of an interrupted run, with the same `runId`, to resume it. */
  readonly journal?: Journal;
  readonly killSwitch?: KillSwitch;
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: RunEvent) => void;
  readonly stepBudget?: number;
  readonly retry?: RetryPolicy;
  /** Wall clock for timeouts and retry delays. Script time comes from `host.clock`. */
  readonly timer?: Clock;
  /** Source of retry jitter, in [0, 1). */
  readonly random?: () => number;
}

export interface RunResult {
  readonly status: RunStatus;
  readonly error?: HiloError;
  readonly issues: readonly GraphIssue[];
}

/** Runs a script from one trigger, or resumes it. Never throws: failures are in the result. */
export async function runGraph(options: RunOptions): Promise<RunResult> {
  return new GraphRun(options).execute();
}

interface ChainEnd {
  readonly stop?: StepResult["stop"];
}

/** Where a chain runs: inside which loops and sequences, and which values it sees. */
interface Frame {
  readonly path: readonly string[];
  readonly scope: Scope;
  readonly parallel: boolean;
  /** Replaying an item that failed: the first step without a result fails again with this. */
  readonly failure?: HiloError;
  /** Inside a Bundle: collecting its transactions, or reading their results. */
  readonly bundle?: BundlePart;
}

function collecting(frame: Frame): boolean {
  return frame.bundle?.phase === "collect";
}

/** These are about the whole run, not about one item. */
const LOOP_ENDING: ReadonlySet<HiloErrorCode> = new Set(["killed", "step-budget"]);

function stepKeyOf(nodeId: string, path: readonly string[]): string {
  const id = encodeURIComponent(nodeId);
  return path.length === 0 ? id : `${id}@${path.join("/")}`;
}

/** Cannot clash with a step key: an encoded block ID never contains a colon. */
function itemKeyOf(path: readonly string[]): string {
  return `item:${path.join("/")}`;
}

/** A step that ran out of time after sending something leaves its outcome unknown. */
function withOutcome(error: HiloError, sent: boolean): HiloError {
  return sent && error.code === "timeout"
    ? new HiloError(error.code, error.message, {
        ...(error.nodeId === undefined ? {} : { nodeId: error.nodeId }),
        cause: error,
        outcomeUnknown: true,
      })
    : error;
}

class GraphRun {
  readonly #o: RunOptions;
  readonly #index: GraphIndex;
  readonly #journal: Journal;
  readonly #timer: Clock;
  readonly #abort = new AbortController();
  readonly #variables = new Map<string, TypedValue>();
  #seq = 0;
  #steps = 0;

  constructor(options: RunOptions) {
    this.#o = options;
    this.#index = indexGraph(options.graph, options.registry);
    this.#journal = options.journal ?? new InMemoryJournal();
    this.#timer = options.timer ?? new SystemClock();
  }

  async execute(): Promise<RunResult> {
    const { graph, registry, mode, mainnetEnabled = false } = this.#o;
    const issues = validateGraph(graph, registry, { mode, mainnetEnabled });
    const problems = issues.filter((issue) => issue.severity === "error");
    if (problems.length > 0) {
      this.#emit({ type: "run:invalid", issues });
      const first = problems[0]?.message ?? "";
      return this.#finish("failed", issues, new HiloError("invalid-graph", first));
    }

    const detach = this.#connectStops();
    try {
      const journaled = await this.#begin();
      if (journaled instanceof HiloError) {
        return this.#finish("failed", issues, journaled);
      }
      const result = await this.#settle(issues);
      await this.#journal.finishRun(this.#o.runId, result.status);
      return result;
    } catch (error) {
      // Only the journal itself can get here. Without it, a run must not go on.
      return this.#finish("failed", issues, toHiloError(error, this.#o.triggerId));
    } finally {
      detach();
    }
  }

  async #settle(issues: readonly GraphIssue[]): Promise<RunResult> {
    try {
      throwIfAborted(this.#abort.signal);
      const { stop } = await this.#chain(this.#o.triggerId, {
        path: [],
        scope: new Scope(),
        parallel: false,
      });
      return stop?.status === "failed"
        ? this.#finish("failed", issues, new HiloError("stopped", stop.reason))
        : this.#finish("succeeded", issues);
    } catch (error) {
      const failure = toHiloError(error, this.#o.triggerId);
      const status: RunStatus =
        failure.code === "killed" || failure.code === "cancelled" ? failure.code : "failed";
      return this.#finish(status, issues, failure);
    }
  }

  #connectStops(): () => void {
    const { signal, killSwitch } = this.#o;
    const cancel = (): void => {
      this.#abort.abort(new HiloError("cancelled", "The run was cancelled."));
    };
    const kill = (): void => {
      this.#abort.abort(new HiloError("killed", killSwitch?.reason ?? "The run was killed."));
    };
    if (killSwitch?.tripped === true) {
      kill();
    } else if (signal?.aborted === true) {
      cancel();
    }
    signal?.addEventListener("abort", cancel, { once: true });
    const offTrip = killSwitch?.onTrip(kill);
    return () => {
      signal?.removeEventListener("abort", cancel);
      offTrip?.();
    };
  }

  /** Records the run, or checks that a recorded one can be resumed. */
  async #begin(): Promise<HiloError | undefined> {
    const { runId, graph, triggerId, mode } = this.#o;
    const trigger = this.#index.nodes.get(triggerId);
    if (trigger === undefined || !isTrigger(trigger.pins)) {
      return new HiloError("unknown-trigger", `"${triggerId}" is not a trigger of this script.`);
    }
    const fingerprint = fingerprintOf(graph);
    const previous = await this.#journal.getRun(runId);
    if (previous !== undefined) {
      if ((await this.#journal.getRunStatus(runId)) === "succeeded") {
        return new HiloError("run-finished", "This run already finished and cannot be resumed.");
      }
      if (
        previous.fingerprint !== fingerprint ||
        previous.triggerId !== triggerId ||
        previous.mode !== mode
      ) {
        return new HiloError(
          "script-changed",
          "The script, trigger or mode changed since this run started. Start a new run instead.",
        );
      }
    } else {
      const startedAt = this.#o.host.clock.now();
      await this.#journal.startRun(runId, { fingerprint, triggerId, mode, startedAt });
    }
    this.#emit({
      type: "run:started",
      scriptId: graph.id,
      triggerId,
      mode,
      resumed: previous !== undefined,
    });
    return undefined;
  }

  /** Runs nodes one after another until the chain ends. */
  async #chain(start: string | undefined, frame: Frame): Promise<ChainEnd> {
    let id = start;
    while (id !== undefined) {
      const resolved = this.#require(id);
      if (resolved.spec.flow.kind === "bundle") {
        const end = await this.#bundle(resolved, resolved.spec.flow, frame);
        if (end.stop !== undefined) {
          return end;
        }
        id = end.next;
        continue;
      }
      const result = await this.#step(resolved, frame);
      if (result.stop !== undefined) {
        return { stop: result.stop };
      }
      const { flow } = resolved.spec;
      if (flow.kind === "loop") {
        const end = await this.#loop(resolved, flow, result, frame);
        if (end.stop !== undefined) {
          return end;
        }
        id = this.#index.execTarget(id, flow.completed);
      } else if (flow.kind === "all") {
        for (const pinId of result.next) {
          const part = `${encodeURIComponent(id)}:${encodeURIComponent(pinId)}`;
          const end = await this.#chain(this.#index.execTarget(id, pinId), {
            ...frame,
            path: [...frame.path, part],
          });
          if (end.stop !== undefined) {
            return end;
          }
        }
        id = undefined;
      } else {
        const [pinId] = result.next;
        id = pinId === undefined ? undefined : this.#index.execTarget(id, pinId);
      }
    }
    return {};
  }

  /**
   * Collects the body's transactions, lets the block send them, and, once they landed, runs the body
   * again for its results: its steps find their transactions done, as in a resumed run.
   */
  async #bundle(
    resolved: ResolvedNode,
    flow: BundleFlow,
    frame: Frame,
  ): Promise<ChainEnd & { readonly next?: string | undefined }> {
    const { runId, host } = this.#o;
    const { id } = resolved.node;
    const key = stepKeyOf(id, frame.path);
    const body = this.#index.execTarget(id, flow.body);
    const within = (phase: BundlePart["phase"]): Frame => ({
      ...frame,
      path: [...frame.path, `${encodeURIComponent(id)}:${encodeURIComponent(flow.body)}`],
      bundle: { key, phase },
    });
    let result: StepResult;
    try {
      const done = (await this.#journal.getStep(runId, key))?.result !== undefined;
      if (!done && frame.failure === undefined && !host.bundles.signed(runId, key)) {
        host.bundles.begin(runId, key);
        const { stop } = await this.#chain(body, within("collect"));
        if (stop !== undefined) {
          throw new HiloError("node-failed", "Stop cannot run inside a Bundle. Nothing was sent.", {
            nodeId: id,
          });
        }
      }
      result = await this.#step(resolved, frame);
    } finally {
      host.bundles.end(runId, key);
    }
    const [pinId = flow.failed] = result.next;
    if (pinId === flow.completed) {
      const { stop } = await this.#chain(body, within("replay"));
      if (stop !== undefined) {
        return { stop };
      }
    }
    return { next: this.#index.execTarget(id, pinId) };
  }

  /**
   * Runs the body once per item, one by one or several at once. Once the loop has to end early, no
   * further item starts, but the running ones finish: a transaction is never abandoned halfway.
   */
  async #loop(
    { node, config }: ResolvedNode,
    flow: LoopFlow,
    result: StepResult,
    frame: Frame,
  ): Promise<ChainEnd> {
    const iterations = result.iterations ?? [];
    const wanted = loopSettings(flow, config);
    // A bundle has one order, and is all or nothing.
    const { atOnce, onFailure } = frame.bundle === undefined ? wanted : ONE_BY_ONE;
    const target = this.#index.execTarget(node.id, flow.body);
    const stepKey = stepKeyOf(node.id, frame.path);
    let next = 0;
    let succeeded = 0;
    let failed = 0;
    let stop: ChainEnd["stop"];
    const errors: HiloError[] = [];

    const runItem = async (index: number, outputs: StepValues): Promise<void> => {
      const path = [...frame.path, `${encodeURIComponent(node.id)}#${String(index)}`];
      const scope = atOnce > 1 ? new Scope(frame.scope) : frame.scope;
      scope.set(node.id, decodeValues(outputs));
      const recorded = onFailure === "continue" ? await this.#recordedFailure(path) : undefined;
      const failure = recorded ?? frame.failure;
      let error: HiloError | undefined;
      try {
        const end = await this.#chain(target, {
          ...frame,
          path,
          scope,
          parallel: frame.parallel || atOnce > 1,
          ...(failure === undefined ? {} : { failure }),
        });
        if (end.stop !== undefined) {
          stop ??= end.stop;
          return;
        }
        succeeded += 1;
      } catch (thrown) {
        error = toHiloError(thrown, node.id);
        if (onFailure === "stop" || this.#endsLoops(error)) {
          throw error;
        }
        if (recorded === undefined) {
          await this.#recordFailure(node.id, path, error);
        }
        failed += 1;
      }
      this.#emitIn(frame, {
        type: "loop:item",
        nodeId: node.id,
        stepKey,
        index,
        total: iterations.length,
        succeeded,
        failed,
        ...(error === undefined ? {} : { error: errorInfo(error) }),
      });
    };

    const worker = async (): Promise<void> => {
      while (stop === undefined && errors.length === 0) {
        const index = next;
        const outputs = iterations[index];
        if (outputs === undefined) {
          return;
        }
        next += 1;
        try {
          throwIfAborted(this.#abort.signal);
          await runItem(index, outputs);
        } catch (error) {
          errors.push(toHiloError(error, node.id));
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(atOnce, iterations.length) }, worker));

    // An unknown outcome matters more than whatever else went wrong at the same time.
    const error = errors.find((each) => each.outcomeUnknown) ?? errors[0];
    if (error !== undefined) {
      throw error;
    }
    if (stop !== undefined) {
      return { stop };
    }
    const { counts } = flow;
    frame.scope.set(node.id, {
      ...decodeValues(result.outputs),
      ...(counts === undefined
        ? {}
        : {
            [counts.succeeded]: { type: "number", value: succeeded },
            [counts.failed]: { type: "number", value: failed },
          }),
    });
    return {};
  }

  /** Whether a failure ends every loop around it, even one that goes on after failures. */
  #endsLoops(error: HiloError): boolean {
    return this.#abort.signal.aborted || error.outcomeUnknown || LOOP_ENDING.has(error.code);
  }

  /** Why an item failed in an earlier attempt at this run. It is not tried again. */
  async #recordedFailure(path: readonly string[]): Promise<HiloError | undefined> {
    const record = await this.#journal.getStep(this.#o.runId, itemKeyOf(path));
    const failure = record?.result?.failure;
    return (
      failure &&
      new HiloError(
        failure.code,
        failure.message,
        failure.nodeId === undefined ? {} : { nodeId: failure.nodeId },
      )
    );
  }

  async #recordFailure(nodeId: string, path: readonly string[], error: HiloError): Promise<void> {
    const { runId, host } = this.#o;
    const key = itemKeyOf(path);
    await this.#journal.startStep(runId, key, {
      nodeId,
      startedAt: host.clock.now(),
      inputs: {},
    });
    await this.#journal.completeStep(runId, key, {
      outputs: {},
      next: [],
      variables: {},
      failure: errorInfo(error),
    });
  }

  /** Runs or replays one node. */
  async #step(resolved: ResolvedNode, frame: Frame): Promise<StepResult> {
    throwIfAborted(this.#abort.signal);
    const budget = this.#o.stepBudget ?? DEFAULT_STEP_BUDGET;
    this.#steps += 1;
    const nodeId = resolved.node.id;
    if (this.#steps > budget) {
      throw new HiloError(
        "step-budget",
        `The run was stopped after ${String(budget)} steps. Check the number of repetitions.`,
        { nodeId },
      );
    }

    const stepKey = stepKeyOf(nodeId, frame.path);
    const record = await this.#journal.getStep(this.#o.runId, stepKey);
    if (record?.result !== undefined) {
      const { result } = record;
      this.#apply(nodeId, result, frame.scope);
      this.#emit({
        type: "node:skipped",
        nodeId,
        stepKey,
        outputs: result.outputs,
        next: result.next,
      });
      return result;
    }
    if (frame.failure !== undefined) {
      throw frame.failure;
    }

    try {
      const result = await this.#runStep(resolved, stepKey, record?.inputs, frame);
      if (!collecting(frame)) {
        await this.#journal.completeStep(this.#o.runId, stepKey, result);
      }
      this.#apply(nodeId, result, frame.scope);
      this.#emitIn(frame, {
        type: "node:success",
        nodeId,
        stepKey,
        outputs: result.outputs,
        next: result.next,
      });
      return result;
    } catch (error) {
      const failure = toHiloError(error, nodeId);
      this.#emit({ type: "node:error", nodeId, stepKey, error: errorInfo(failure) });
      throw failure;
    }
  }

  #apply(nodeId: string, result: StepResult, scope: Scope): void {
    scope.set(nodeId, decodeValues(result.outputs));
    for (const [name, value] of Object.entries(decodeValues(result.variables))) {
      this.#variables.set(name, value);
    }
  }

  /** Runs one node, retrying transient failures until something irreversible has begun. */
  async #runStep(
    resolved: ResolvedNode,
    stepKey: string,
    recorded: StepValues | undefined,
    frame: Frame,
  ): Promise<StepResult> {
    const nodeId = resolved.node.id;
    const definition = this.#definition(resolved);
    const { attempts, baseDelayMs } = this.#o.retry ?? { attempts: 3, baseDelayMs: 500 };
    const random = this.#o.random ?? Math.random;
    // Kept across attempts: a retry must act on the same values.
    let inputs = recorded === undefined ? undefined : decodeValues(recorded);

    for (let attempt = 1; ; attempt += 1) {
      const step = new StepScope(this.#abort.signal);
      const timer = new StepTimer(this.#timer, definition.timeoutMs, step.abort, definition.title);
      const written = new Map<string, TypedValue>();
      const ctx = this.#context(definition, stepKey, step, timer, written, frame, nodeId);
      try {
        return await timer.run(async () => {
          if (inputs === undefined) {
            inputs = await this.#inputs(resolved, stepKey, ctx, new Map(), frame);
            const startedAt = this.#o.host.clock.now();
            await this.#journal.startStep(this.#o.runId, stepKey, {
              nodeId,
              startedAt,
              inputs: encodeValues(inputs),
            });
          }
          throwIfAborted(step.abort.signal);
          if (attempt === 1) {
            this.#emitIn(frame, {
              type: "node:start",
              nodeId,
              stepKey,
              inputs: encodeValues(inputs),
            });
          }
          const outcome = await definition.run({
            inputs: plainValues(inputs),
            config: resolved.config,
            ctx,
          });
          return this.#result(resolved, outcome, written);
        });
      } catch (error) {
        const failure = withOutcome(toHiloError(error, nodeId), step.irreversible);
        if (!failure.retryable || step.irreversible || attempt >= attempts) {
          throw failure;
        }
        const delayMs = Math.round(baseDelayMs * 2 ** (attempt - 1) * (0.5 + random() / 2));
        this.#emitIn(frame, {
          type: "node:retry",
          nodeId,
          stepKey,
          attempt,
          delayMs,
          reason: failure.message,
        });
        await this.#timer.sleep(delayMs, this.#abort.signal);
      } finally {
        step.close();
      }
    }
  }

  #result(
    { spec, pins }: ResolvedNode,
    outcome: Outcome<DynamicValues, string>,
    written: ReadonlyMap<string, TypedValue>,
  ): StepResult {
    const check = (outputs: DynamicValues): StepValues =>
      encodeValues(checkOutputs(spec.title, pins.outputs, outputs));
    const execPins = Object.entries(pins.outputs).flatMap(([id, pin]) =>
      isExecPin(pin) ? [id] : [],
    );
    const fallback = spec.flow.kind === "one" ? execPins.filter((id) => id === "exec") : execPins;
    const next =
      outcome.next === undefined
        ? fallback
        : typeof outcome.next === "string"
          ? [outcome.next]
          : [...outcome.next];
    const unknown = next.find((id) => !execPins.includes(id));
    if (unknown !== undefined) {
      throw new HiloError("bad-output", `${spec.title} has no execution output "${unknown}".`);
    }
    return {
      outputs: check(outcome.outputs),
      next,
      variables: encodeValues(Object.fromEntries(written)),
      ...(outcome.iterations === undefined ? {} : { iterations: outcome.iterations.map(check) }),
      ...(outcome.stop === undefined ? {} : { stop: outcome.stop }),
    };
  }

  /** Resolves data inputs: wire, then literal, then default. Pulls pure nodes on demand. */
  async #inputs(
    { node, spec, pins }: ResolvedNode,
    stepKey: string,
    ctx: ExecutionContext,
    memo: Map<string, TypedValues>,
    frame: Frame,
  ): Promise<TypedValues> {
    const values: Record<string, TypedValue> = {};
    for (const [pinId, pin] of dataPins(pins.inputs)) {
      const [edge] = this.#index.incoming(node.id, pinId);
      const json = node.literals[pinId] ?? pin.defaultValue;
      if (edge !== undefined) {
        const source = this.#require(edge.from.node);
        const outputs = isPure(source.pins)
          ? await this.#evaluate(source, stepKey, ctx, memo, frame)
          : frame.scope.get(edge.from.node);
        const typed = outputs?.[edge.from.pin];
        if (typed !== undefined) {
          values[pinId] = convertValue(typed, pin.type, pin.accepts);
        } else if (!pin.optional) {
          throw new HiloError(
            "value-unset",
            `${spec.title} › ${pinLabel(pinId, pin)} needs a value from ${source.spec.title}, which has not produced one yet.`,
            { nodeId: node.id },
          );
        }
      } else if (json !== undefined) {
        values[pinId] = decodeForPin(pinId, pin, json);
      }
    }
    return values;
  }

  async #evaluate(
    resolved: ResolvedNode,
    stepKey: string,
    ctx: ExecutionContext,
    memo: Map<string, TypedValues>,
    frame: Frame,
  ): Promise<TypedValues> {
    const nodeId = resolved.node.id;
    const known = memo.get(nodeId);
    if (known !== undefined) {
      return known;
    }
    const inputs = await this.#inputs(resolved, stepKey, ctx, memo, frame);
    const definition = this.#definition(resolved);
    let outputs: TypedValues;
    try {
      const outcome = await definition.run({
        inputs: plainValues(inputs),
        config: resolved.config,
        ctx,
      });
      outputs = checkOutputs(definition.title, resolved.pins.outputs, outcome.outputs);
    } catch (error) {
      throw toHiloError(error, nodeId);
    }
    memo.set(nodeId, outputs);
    this.#emitIn(frame, {
      type: "node:evaluated",
      nodeId,
      stepKey,
      outputs: encodeValues(outputs),
    });
    return outputs;
  }

  #context(
    definition: NodeDefinition,
    stepKey: string,
    step: StepScope,
    timer: StepTimer,
    written: Map<string, TypedValue>,
    frame: Frame,
    nodeId: string,
  ): ExecutionContext {
    const { runId, graph, mode, host, killSwitch } = this.#o;
    const signal = step.abort.signal;
    const handle: StepHandle = {
      runId,
      nodeId,
      stepKey,
      mode,
      signal,
      ...(frame.bundle === undefined ? {} : { bundle: frame.bundle }),
      emit: (event) => {
        if (!step.closed) {
          this.#emitIn(frame, { ...event, nodeId, stepKey });
        }
      },
      beginIrreversible: () => {
        throwIfAborted(signal);
        if (step.closed || killSwitch?.tripped === true) {
          throw new HiloError("step-over", `${definition.title} already ended. Nothing was sent.`);
        }
        if (definition.sideEffect !== "onchain-write" && definition.sideEffect !== "external") {
          throw new HiloError("node-failed", `${definition.title} may not change anything.`);
        }
        step.irreversible = true;
      },
    };
    const capabilities = host.forStep(handle);
    const vars: VariableStore = {
      get: (name) => written.get(name) ?? this.#variables.get(name),
      set: (name, value) => {
        if (frame.parallel) {
          throw new HiloError(
            "node-failed",
            `${definition.title} cannot set a variable inside a parallel loop.`,
          );
        }
        written.set(name, value);
      },
    };
    return {
      ...capabilities,
      confirm: {
        request: async (request) => {
          this.#emit({ type: "confirm:requested", nodeId, stepKey, ...request });
          timer.pause(); // the user may take as long as they need
          try {
            const approved = await capabilities.confirm.request(request);
            this.#emit({ type: "confirm:resolved", nodeId, stepKey, approved });
            return approved;
          } finally {
            timer.resume();
          }
        },
      },
      run: { id: runId, mode, scriptId: graph.id, stepKey },
      defaults: { chain: chainRef(graph.settings.chainDefault) },
      signal,
      clock: host.clock,
      vars,
      log: (level, message, data) => {
        handle.emit({ type: "log", level, message, ...(data === undefined ? {} : { data }) });
      },
    };
  }

  #require(id: string): ResolvedNode {
    const resolved = this.#index.nodes.get(id);
    if (resolved === undefined) {
      throw new HiloError("invalid-graph", `Block "${id}" does not exist.`);
    }
    return resolved;
  }

  #definition({ node }: ResolvedNode): NodeDefinition {
    const definition = this.#o.registry.get(node.type);
    if (definition === undefined) {
      throw new HiloError("invalid-graph", `Unknown block type "${node.type}".`);
    }
    return definition;
  }

  #finish(status: RunStatus, issues: readonly GraphIssue[], error?: HiloError): RunResult {
    this.#emit({
      type: "run:finished",
      status,
      ...(error === undefined ? {} : { error: errorInfo(error) }),
    });
    return { status, issues, ...(error === undefined ? {} : { error }) };
  }

  /** Collecting for a Bundle is a rehearsal: the body is reported when it runs for real. */
  #emitIn(frame: Frame, body: RunEventBody): void {
    if (!collecting(frame)) {
      this.#emit(body);
    }
  }

  #emit(body: RunEventBody): void {
    const event: RunEvent = {
      ...body,
      runId: this.#o.runId,
      seq: this.#seq,
      at: this.#o.host.clock.now(),
    };
    this.#seq += 1;
    try {
      this.#o.onEvent?.(event);
    } catch {
      // A broken listener must never affect a run that may be moving funds.
    }
  }
}

/** Lifetime of one attempt at a step. Aborts with the run; closed when the attempt ends. */
class StepScope {
  readonly abort = new AbortController();
  irreversible = false;
  closed = false;
  readonly #parent: AbortSignal;
  readonly #follow = (): void => {
    this.abort.abort(this.#parent.reason);
  };

  constructor(parent: AbortSignal) {
    this.#parent = parent;
    if (parent.aborted) {
      this.#follow();
    }
    parent.addEventListener("abort", this.#follow, { once: true });
  }

  close(): void {
    this.closed = true;
    this.#parent.removeEventListener("abort", this.#follow);
  }
}

function errorInfo(error: HiloError): ErrorInfo {
  return {
    code: error.code,
    message: error.message,
    ...(error.nodeId === undefined ? {} : { nodeId: error.nodeId }),
  };
}

/** Everything that affects behavior; layout and comments do not. */
function fingerprintOf(graph: Graph): string {
  return JSON.stringify({
    nodes: graph.nodes.map(({ id, type, config, literals }) => ({ id, type, config, literals })),
    edges: graph.edges.map(({ from, to }) => ({ from, to })),
    settings: graph.settings,
    variables: graph.variables,
  });
}
