import type { RpcTransport } from "@solana/kit";

/** Who serves an RPC: Solana's public endpoints, a provider with a key, or a local Surfpool. */
export type EndpointKind = "public" | "provider" | "local";

/** Solana's own public endpoints. Their limits are low and shared by everyone on the same IP. */
export function endpointKind(url: string): EndpointKind {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return "provider";
  }
  if (host === "127.0.0.1" || host === "localhost" || host === "[::1]" || host === "::1") {
    return "local";
  }
  return host === "solana.com" || host.endsWith(".solana.com") ? "public" : "provider";
}

/** At most `count` requests in any `ms` window. */
export interface Rate {
  readonly count: number;
  readonly ms: number;
}

export interface QueueLimits {
  /** All requests together. None: as fast as the endpoint answers. */
  readonly overall?: Rate;
  /** Each method on its own, until a 429 says the method's real limit. */
  readonly perMethod?: Rate;
  /** Methods whose window holds a different count than `perMethod`'s. */
  readonly methods?: Readonly<Record<string, number>>;
  /** Tries after a 429 before giving up. */
  readonly retries: number;
}

/**
 * What Hilo sends of a limit: a fifth less. Refused requests count too, and the endpoint's count ran
 * one or two ahead of Hilo's in a trace, so one below was not enough.
 */
function belowLimit(limit: number): number {
  return Math.max(1, limit - Math.ceil(limit / 5));
}

/**
 * What Solana's public endpoints allow per method in a sliding 10 s window, from their
 * `x-ratelimit-method-limit` header (devnet and mainnet alike, read 2026-12-21). Refused requests
 * count too. A method not listed (sends among them, which are rare) starts at the lowest, and a
 * 429 that names its limit sets it.
 */
const PUBLIC_METHOD_LIMITS: Readonly<Record<string, number>> = {
  getBalance: 150,
  getMinimumBalanceForRentExemption: 150,
  getGenesisHash: 150,
  simulateTransaction: 150,
  getLatestBlockhash: 100,
  getAccountInfo: 50,
  getMultipleAccounts: 50,
  getTokenAccountsByOwner: 10,
  getSignatureStatuses: 10,
  getSignaturesForAddress: 10,
};

/**
 * Solana's public endpoints count each method separately (above) and answer a 429 with
 * `Retry-After: 10`; about 100 requests per 10 s in all (Solana's documentation). A free Helius
 * key allows 10 requests a second. Hilo stays under both; `HILO_SOLANA_RPS` sets a provider's
 * rate.
 */
export const DEFAULT_LIMITS: Readonly<Record<EndpointKind, QueueLimits>> = {
  public: {
    overall: { count: 90, ms: 10_000 },
    // 11 s: the server still counted requests 10.0 s old (traced 2026-12-21).
    perMethod: { count: 8, ms: 11_000 },
    methods: Object.fromEntries(
      Object.entries(PUBLIC_METHOD_LIMITS).map(([method, limit]) => [method, belowLimit(limit)]),
    ),
    retries: 4,
  },
  provider: { overall: { count: 8, ms: 1_000 }, retries: 4 },
  // Surfpool answers locally, but reads mainnet's accounts on first use: those can fail upstream.
  local: { retries: 4 },
};

/** Only reads share an answer; anything else (sending, airdrops, simulations) goes on its own. */
function isRead(method: string): boolean {
  return method.startsWith("get") || method === "isBlockhashValid";
}
const MAX_BACKOFF_MS = 8_000;

/** What a queue reports, for the editor's network status. */
export interface QueueStats {
  readonly kind: EndpointKind;
  /** Requests sent since the runner started. */
  readonly sent: number;
  /** 429 answers since the runner started. */
  readonly limited: number;
  /** When the last 429 came, if any. */
  readonly limitedAt: number | undefined;
  /** Requests waiting for their turn now. */
  readonly waiting: number;
}

interface JsonRpcPayload {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
}

/** The status of a failed HTTP request, from Kit's transport error. */
export function httpStatus(error: unknown): number | undefined {
  const context = (error as { context?: { statusCode?: unknown } } | null)?.context;
  return typeof context?.statusCode === "number" ? context.statusCode : undefined;
}

/** Seconds a 429 asks to wait, from its Retry-After header. */
function retryAfterMs(error: unknown): number | undefined {
  const headers = (error as { context?: { headers?: unknown } } | null)?.context?.headers;
  const value = headers instanceof Headers ? headers.get("retry-after") : null;
  const seconds = value === null ? Number.NaN : Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds * 1_000, 30_000) : undefined;
}

/** The time source, replaceable in tests. */
export interface QueueClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const REAL_CLOCK: QueueClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/** The limit a 429 names for its method, from `x-ratelimit-method-limit`. */
function methodLimit(error: unknown): number | undefined {
  const headers = (error as { context?: { headers?: unknown } } | null)?.context?.headers;
  const value = headers instanceof Headers ? headers.get("x-ratelimit-method-limit") : null;
  const count = value === null ? Number.NaN : Number(value);
  return Number.isInteger(count) && count > 0 ? count : undefined;
}

/**
 * Whether a Surfpool answer to a read is a failure to read its upstream, which a later try may not
 * have. Surfpool answers HTTP 200 with `-32603 Internal error` and the upstream's reason in `data`,
 * worded per method ("Failed to get token accounts by owner …: HTTP status client error (429 Too
 * Many Requests)", "…: error sending request", seen 2026-12-21). A read Surfpool answers alone does
 * not fail that way, so the code is enough; a bad request has its own code (-32602).
 */
function upstreamFailed(answer: unknown): boolean {
  return (answer as { error?: { code?: unknown } } | null)?.error?.code === -32603;
}

/**
 * A sliding window: at most `count` requests leave in any `ms`, in order of arrival. A 429 pauses it
 * and may lower its count.
 */
class Window {
  readonly #clock: QueueClock;
  readonly #ms: number;
  #count: number;
  readonly #times: number[] = [];
  #pausedUntil = 0;
  #chain: Promise<void> = Promise.resolve();

  constructor({ count, ms }: Rate, clock: QueueClock) {
    this.#count = count;
    this.#ms = ms;
    this.#clock = clock;
  }

  /** A 429: nothing leaves before `until`, and at most `count` per window from then on. */
  refused(until: number, count: number | undefined): void {
    this.#pausedUntil = Math.max(this.#pausedUntil, until);
    if (count !== undefined) {
      this.#count = Math.min(this.#count, belowLimit(count));
    }
  }

  async take(signal: AbortSignal | undefined): Promise<void> {
    if (this.#count === Number.POSITIVE_INFINITY && this.#pausedUntil === 0) {
      return;
    }
    const mine = this.#chain.then(async () => {
      for (;;) {
        signal?.throwIfAborted();
        const now = this.#clock.now();
        if (now < this.#pausedUntil) {
          await this.#clock.sleep(this.#pausedUntil - now);
          continue;
        }
        while (this.#times.length > 0 && (this.#times[0] ?? 0) <= now - this.#ms) {
          this.#times.shift();
        }
        if (this.#times.length < this.#count) {
          this.#times.push(now);
          return;
        }
        await this.#clock.sleep((this.#times[0] ?? now) + this.#ms - now);
      }
    });
    // The next caller waits for this one's turn, even if this one was aborted.
    this.#chain = mine.catch(() => undefined);
    await mine;
  }
}

/**
 * Wraps an RPC transport so one endpoint is never asked more than it allows: requests wait their
 * turn in sliding windows (per method and overall), identical reads in flight share one answer,
 * and a 429 is retried after the pause it asks for, during which that method (or, without per-method
 * limits, the whole endpoint) waits.
 */
export class RpcQueue {
  readonly kind: EndpointKind;
  readonly #inner: RpcTransport;
  readonly #limits: QueueLimits;
  readonly #clock: QueueClock;
  readonly #inFlight = new Map<string, Promise<unknown>>();
  readonly #overall: Window | undefined;
  readonly #methods = new Map<string, Window>();
  #sent = 0;
  #limited = 0;
  #limitedAt: number | undefined;
  #waiting = 0;

  constructor(
    inner: RpcTransport,
    kind: EndpointKind,
    limits: QueueLimits = DEFAULT_LIMITS[kind],
    clock: QueueClock = REAL_CLOCK,
  ) {
    this.#inner = inner;
    this.kind = kind;
    this.#limits = limits;
    this.#clock = clock;
    this.#overall = limits.overall === undefined ? undefined : new Window(limits.overall, clock);
  }

  stats(): QueueStats {
    return {
      kind: this.kind,
      sent: this.#sent,
      limited: this.#limited,
      limitedAt: this.#limitedAt,
      waiting: this.#waiting,
    };
  }

  /** The transport to give Kit. */
  readonly transport: RpcTransport = <T>(config: Parameters<RpcTransport>[0]): Promise<T> => {
    const payload = config.payload as JsonRpcPayload;
    const method = typeof payload.method === "string" ? payload.method : "";
    if (!isRead(method)) {
      return this.#send(method, config) as Promise<T>;
    }
    // Kit sends some numbers as bigints, which JSON.stringify refuses.
    const key = `${method}:${JSON.stringify(payload.params ?? null, (_, value: unknown) =>
      typeof value === "bigint" ? `${value.toString()}n` : value,
    )}`;
    let shared = this.#inFlight.get(key);
    if (shared === undefined) {
      shared = this.#send(method, config).finally(() => {
        this.#inFlight.delete(key);
      });
      this.#inFlight.set(key, shared);
    }
    // Each caller gets its own request's id back.
    return shared.then((answer) =>
      answer !== null && typeof answer === "object" && "id" in answer
        ? { ...answer, id: payload.id }
        : answer,
    ) as Promise<T>;
  };

  #method(method: string): Window | undefined {
    const rate = this.#limits.perMethod;
    if (rate === undefined) {
      return undefined;
    }
    let window = this.#methods.get(method);
    if (window === undefined) {
      window = new Window(
        { ...rate, count: this.#limits.methods?.[method] ?? rate.count },
        this.#clock,
      );
      this.#methods.set(method, window);
    }
    return window;
  }

  async #send(method: string, config: Parameters<RpcTransport>[0]): Promise<unknown> {
    const own = this.#method(method);
    for (let attempt = 0; ; attempt += 1) {
      this.#waiting += 1;
      try {
        await own?.take(config.signal);
        await this.#overall?.take(config.signal);
      } finally {
        this.#waiting -= 1;
      }
      this.#sent += 1;
      try {
        const answer = await this.#inner(config);
        if (this.kind !== "local" || !isRead(method) || !upstreamFailed(answer)) {
          return answer;
        }
        if (attempt >= this.#limits.retries) {
          return answer;
        }
        // Surfpool could not read mainnet just now (limited, or unreachable): wait and ask again.
        this.#limited += 1;
        this.#limitedAt = this.#clock.now();
        await this.#clock.sleep(
          Math.min(500 * 2 ** attempt, MAX_BACKOFF_MS) + Math.floor(Math.random() * 250),
        );
      } catch (error) {
        if (httpStatus(error) !== 429 || attempt >= this.#limits.retries) {
          throw error;
        }
        this.#limited += 1;
        this.#limitedAt = this.#clock.now();
        const wait =
          retryAfterMs(error) ??
          Math.min(500 * 2 ** attempt, MAX_BACKOFF_MS) + Math.floor(Math.random() * 250);
        const until = this.#clock.now() + wait;
        // A method's own limit holds back only that method; otherwise the endpoint is overloaded.
        if (own !== undefined) {
          own.refused(until, methodLimit(error));
        } else {
          this.#overall?.refused(until, undefined);
        }
      }
    }
  }
}

/**
 * A Surfpool fork reading mainnet through the public RPC: it asks mainnet again for every token
 * listing, so those keep to the public limit; everything else is answered locally.
 */
export const FORK_OF_PUBLIC_LIMITS: QueueLimits = {
  perMethod: { count: Number.POSITIVE_INFINITY, ms: 11_000 },
  methods: {
    getTokenAccountsByOwner: belowLimit(PUBLIC_METHOD_LIMITS.getTokenAccountsByOwner ?? 10),
    getSignaturesForAddress: belowLimit(PUBLIC_METHOD_LIMITS.getSignaturesForAddress ?? 10),
  },
  retries: 4,
};

/** Limits for an endpoint, with `HILO_SOLANA_RPS` setting a provider's requests per second. */
export function limitsFor(kind: EndpointKind, perSecond: string | undefined): QueueLimits {
  const chosen = Number(perSecond);
  if (kind !== "provider" || perSecond === undefined || !(chosen > 0)) {
    return DEFAULT_LIMITS[kind];
  }
  return { ...DEFAULT_LIMITS.provider, overall: { count: Math.ceil(chosen), ms: 1_000 } };
}
