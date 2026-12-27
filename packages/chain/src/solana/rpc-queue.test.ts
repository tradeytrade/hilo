import {
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  SolanaError,
  type RpcTransport,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  FORK_OF_PUBLIC_LIMITS,
  RpcQueue,
  endpointKind,
  limitsFor,
  type QueueClock,
} from "./rpc-queue";

/** A clock that only moves when the queue sleeps, so timings are exact. */
function fakeClock(): QueueClock & { readonly slept: number[] } {
  let now = 0;
  const slept: number[] = [];
  return {
    slept,
    now: () => now,
    // What was already due runs first, as it would before a real timer fires.
    sleep: async (ms) => {
      slept.push(ms);
      await new Promise((resolve) => setTimeout(resolve, 0));
      now += ms;
    },
  };
}

function limited(retryAfter?: string, methodLimit?: string): SolanaError {
  const headers = new Headers();
  if (retryAfter !== undefined) {
    headers.set("retry-after", retryAfter);
  }
  if (methodLimit !== undefined) {
    headers.set("x-ratelimit-method-limit", methodLimit);
  }
  return new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, {
    headers,
    message: "Too Many Requests",
    statusCode: 429,
  });
}

interface Call {
  readonly method: string;
  readonly at: number;
}

/** A transport that answers `{ id, result: method }`, failing first as told. */
function fakeTransport(
  clock: QueueClock,
  failures: SolanaError[] = [],
): {
  transport: RpcTransport;
  calls: Call[];
} {
  const calls: Call[] = [];
  const transport = (async ({ payload }: { payload: unknown }) => {
    const { id, method } = payload as { id: number; method: string };
    calls.push({ method, at: clock.now() });
    await Promise.resolve();
    const failure = failures.shift();
    if (failure !== undefined) {
      throw failure;
    }
    return { jsonrpc: "2.0", id, result: method };
  }) as RpcTransport;
  return { transport, calls };
}

const ask = (queue: RpcQueue, method: string, id = 1, params: unknown[] = []) =>
  queue.transport<{ id: number; result: string }>({
    payload: { jsonrpc: "2.0", id, method, params },
  });

describe("RpcQueue", () => {
  it("knows Solana's public endpoints, local ones and providers, never by key", () => {
    expect(endpointKind("https://api.devnet.solana.com")).toBe("public");
    expect(endpointKind("https://api.mainnet-beta.solana.com")).toBe("public");
    expect(endpointKind("http://127.0.0.1:8899")).toBe("local");
    expect(endpointKind("https://devnet.helius-rpc.com/?api-key=x")).toBe("provider");
    expect(endpointKind("not a url")).toBe("provider");
    expect(limitsFor("provider", "25")).toMatchObject({ overall: { count: 25, ms: 1_000 } });
    // A setting cannot loosen the public endpoints, whose limits are not ours to choose.
    expect(limitsFor("public", "25")).toMatchObject({
      perMethod: { count: 8, ms: 11_000 },
      methods: { getTokenAccountsByOwner: 8, getMultipleAccounts: 40 },
    });
    expect(limitsFor("provider", "nonsense")).toMatchObject({ overall: { count: 8 } });
  });

  it("sends at most so many requests in any window, in order of arrival", async () => {
    const clock = fakeClock();
    const { transport, calls } = fakeTransport(clock);
    const queue = new RpcQueue(
      transport,
      "provider",
      { overall: { count: 3, ms: 1_000 }, retries: 0 },
      clock,
    );
    await Promise.all(Array.from({ length: 7 }, (_, i) => ask(queue, "getBalance", i, [i])));
    expect(calls.map(({ at }) => at)).toEqual([0, 0, 0, 1_000, 1_000, 1_000, 2_000]);
    expect(queue.stats()).toMatchObject({ kind: "provider", sent: 7, limited: 0, waiting: 0 });
  });

  it("counts each method on its own, and learns a method's limit from its 429", async () => {
    const clock = fakeClock();
    const calls: Call[] = [];
    let refuse = true;
    const transport = (async ({ payload }: { payload: unknown }) => {
      const { id, method } = payload as { id: number; method: string };
      calls.push({ method, at: clock.now() });
      await Promise.resolve();
      if (method === "getTokenAccountsByOwner" && refuse) {
        refuse = false;
        throw limited("10", "4");
      }
      return { jsonrpc: "2.0", id, result: method };
    }) as RpcTransport;
    const queue = new RpcQueue(
      transport,
      "public",
      { perMethod: { count: 30, ms: 10_000 }, retries: 2 },
      clock,
    );
    const first = ask(queue, "getTokenAccountsByOwner", 0, ["first"]);
    // Refused, the listing waits 10 s; another method is not held back.
    await ask(queue, "getBalance", 1);
    expect(calls.find(({ method }) => method === "getBalance")?.at).toBe(0);
    await first;
    // From then on 3 listings per 10 s: a fifth (rounded up) below the 4 the endpoint allows.
    await Promise.all(
      Array.from({ length: 7 }, (_, i) => ask(queue, "getTokenAccountsByOwner", i + 2, [i])),
    );
    const listings = calls.filter(({ method }) => method === "getTokenAccountsByOwner");
    expect(listings.map(({ at }) => at)).toEqual([
      0, 10_000, 10_000, 10_000, 20_000, 20_000, 20_000, 30_000, 30_000,
    ]);
  });

  it("shares one answer among identical reads in flight, each with its own id", async () => {
    const clock = fakeClock();
    const { transport, calls } = fakeTransport(clock);
    const queue = new RpcQueue(transport, "provider", undefined, clock);
    const answers = await Promise.all([
      ask(queue, "getBalance", 1, ["A"]),
      ask(queue, "getBalance", 2, ["A"]),
      ask(queue, "getBalance", 3, ["B"]),
    ]);
    expect(answers.map(({ id }) => id)).toEqual([1, 2, 3]);
    expect(calls).toHaveLength(2);
    // Anything but a read goes on its own, even when identical.
    await Promise.all([
      ask(queue, "requestAirdrop", 4, ["A"]),
      ask(queue, "requestAirdrop", 5, ["A"]),
    ]);
    expect(calls).toHaveLength(4);
    // Kit passes some numbers as bigints.
    await Promise.all([
      ask(queue, "getMinimumBalanceForRentExemption", 7, [165n]),
      ask(queue, "getMinimumBalanceForRentExemption", 8, [165n]),
    ]);
    expect(calls).toHaveLength(5);
    // Once answered, the same read is asked again.
    await ask(queue, "getBalance", 6, ["A"]);
    expect(calls).toHaveLength(6);
  });

  it("waits as long as a 429 asks, holding the whole provider back, then retries", async () => {
    const clock = fakeClock();
    const { transport, calls } = fakeTransport(clock, [limited("3"), limited()]);
    const queue = new RpcQueue(
      transport,
      "provider",
      { overall: { count: 10, ms: 1_000 }, retries: 4 },
      clock,
    );
    const answer = await ask(queue, "getSlot");
    expect(answer.result).toBe("getSlot");
    expect(calls.map(({ at }) => at)[1]).toBe(3_000);
    // The second wait is the backoff: 1 s doubled from 0.5 s, plus up to 0.25 s.
    expect((calls[2]?.at ?? 0) - 3_000).toBeGreaterThanOrEqual(1_000);
    expect((calls[2]?.at ?? 0) - 3_000).toBeLessThan(1_250 + 100);
    expect(queue.stats()).toMatchObject({ limited: 2, limitedAt: 3_000 });
  });

  it("gives up after its retries, with the endpoint's own error", async () => {
    const clock = fakeClock();
    const { transport, calls } = fakeTransport(clock, [limited("1"), limited("1"), limited("1")]);
    const queue = new RpcQueue(
      transport,
      "provider",
      { overall: { count: 10, ms: 1_000 }, retries: 2 },
      clock,
    );
    await expect(ask(queue, "getSlot")).rejects.toThrow(SolanaError);
    expect(calls).toHaveLength(3);
  });

  it("keeps a fork of the public RPC to its token-listing limit, and nothing else", async () => {
    const clock = fakeClock();
    const { transport, calls } = fakeTransport(clock);
    const queue = new RpcQueue(transport, "local", FORK_OF_PUBLIC_LIMITS, clock);
    await Promise.all([
      ...Array.from({ length: 40 }, (_, i) => ask(queue, "getBalance", i, [i])),
      ...Array.from({ length: 10 }, (_, i) => ask(queue, "getTokenAccountsByOwner", i, [i])),
    ]);
    expect(calls.filter(({ at }) => at === 0)).toHaveLength(48);
    expect(calls.filter(({ at }) => at === 11_000)).toHaveLength(2);
  });

  it("asks a Surfpool again when it could not read mainnet just now, and only then", async () => {
    const clock = fakeClock();
    const answers = [
      "Failed to get token accounts by owner X: error sending request",
      "Failed to get token accounts by owner X: HTTP status client error (429 Too Many Requests)",
    ];
    const calls: string[] = [];
    const transport = (({ payload }: { payload: unknown }) => {
      const { id, method } = payload as { id: number; method: string };
      calls.push(method);
      const data = method === "getTokenAccountsByOwner" ? answers.shift() : undefined;
      if (method === "getProgramAccounts") {
        return Promise.resolve({ jsonrpc: "2.0", id, error: { code: -32602, data: "bad filter" } });
      }
      return Promise.resolve(
        data === undefined
          ? { jsonrpc: "2.0", id, result: method }
          : { jsonrpc: "2.0", id, error: { code: -32603, message: "Internal error", data } },
      );
    }) as RpcTransport;
    const queue = new RpcQueue(transport, "local", undefined, clock);
    expect((await ask(queue, "getTokenAccountsByOwner")).result).toBe("getTokenAccountsByOwner");
    expect(calls).toHaveLength(3);
    expect(queue.stats()).toMatchObject({ limited: 2 });
    // Any other error is the answer: asking again would not change it.
    const other = await queue.transport<{ error: unknown }>({
      payload: { jsonrpc: "2.0", id: 9, method: "getProgramAccounts", params: [] },
    });
    expect(other.error).toEqual({ code: -32602, data: "bad filter" });
    expect(calls).toHaveLength(4);
  });

  it("never waits for a local Surfpool", async () => {
    const clock = fakeClock();
    const { transport } = fakeTransport(clock);
    const queue = new RpcQueue(transport, "local", undefined, clock);
    await Promise.all(Array.from({ length: 50 }, (_, i) => ask(queue, "getBalance", i, [i])));
    expect(clock.slept).toEqual([]);
  });
});
