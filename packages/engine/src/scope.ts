import type { TypedValues } from "./step-values";

/**
 * The outputs each block produced last. An item of a parallel loop gets a scope of its own: it sees
 * what ran before the loop and its own blocks, never another item's.
 */
export class Scope {
  readonly #values = new Map<string, TypedValues>();

  constructor(private readonly parent?: Scope) {}

  get(nodeId: string): TypedValues | undefined {
    return this.#values.get(nodeId) ?? this.parent?.get(nodeId);
  }

  set(nodeId: string, values: TypedValues): void {
    this.#values.set(nodeId, values);
  }
}
