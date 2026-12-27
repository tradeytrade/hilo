/**
 * The only host APIs the pure packages may use: they exist in browsers, workers and Node alike.
 * Declared by hand so that neither DOM nor Node globals typecheck in `engine` and `nodes`.
 */
interface AbortSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: "abort", listener: () => void): void;
}

declare class AbortController {
  readonly signal: AbortSignal;
  abort(reason?: unknown): void;
}

/** A number in browsers and an object in Node, so it is opaque here. */
interface TimerHandle {
  readonly timer: never;
}

declare function setTimeout(callback: () => void, ms: number): TimerHandle;
declare function clearTimeout(id: TimerHandle | undefined): void;
