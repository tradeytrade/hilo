import { nativeToken, type SolanaAddress, type SolanaTokenRef } from "@hilo/graph";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { ASSOCIATED_TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { describe, expect, it, vi } from "vitest";
import { JupiterClient, NoJupiterRouteError } from "./jupiter";
import { JUPITER_PROGRAM_ADDRESS, USDC_MINT, WRAPPED_SOL_MINT } from "./programs";

const SOL = nativeToken("solana-fork");
const USDC: SolanaTokenRef = {
  family: "solana",
  chain: "solana-fork",
  address: USDC_MINT,
  symbol: "USDC",
  decimals: 6,
  program: "token",
};
const TAKER = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

const instruction = (programId: string, bytes: number[]) => ({
  programId,
  accounts: [{ pubkey: TAKER, isSigner: true, isWritable: false }],
  data: Buffer.from(bytes).toString("base64"),
});

const ANSWER = {
  inputMint: WRAPPED_SOL_MINT,
  outputMint: USDC_MINT,
  inAmount: "1000",
  outAmount: "57",
  routePlan: [
    { swapInfo: { label: "Whirlpool" } },
    { swapInfo: { label: "Raydium" } },
    { swapInfo: { label: "Whirlpool" } },
  ],
  setupInstructions: [instruction(TOKEN, [17])],
  swapInstruction: instruction(JUPITER_PROGRAM_ADDRESS, [1, 2, 3]),
  cleanupInstruction: instruction(TOKEN, [9]),
  otherInstructions: [],
  addressesByLookupTableAddress: { [TAKER]: [TOKEN] },
};

function client(answer: unknown, env = {}, status = 200) {
  const fetch = vi.fn((_url: URL, _init?: RequestInit) =>
    Promise.resolve(new Response(JSON.stringify(answer), { status })),
  );
  return {
    fetch,
    jupiter: new JupiterClient(env, { fetch: fetch as typeof globalThis.fetch, intervalMs: 1 }),
  };
}

const request = { input: SOL, output: USDC, amount: 1000n, slippageBps: 100, taker: TAKER };

describe("JupiterClient", () => {
  it("asks for on-chain venues only on a fork, and returns the instructions in order", async () => {
    const { jupiter, fetch } = client(ANSWER, { JUPITER_API_KEY: "key" });
    const swap = await jupiter.build(request);
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(Object.fromEntries(url?.searchParams ?? [])).toMatchObject({
      inputMint: WRAPPED_SOL_MINT,
      amount: "1000",
      slippageBps: "100",
      taker: TAKER,
      dexes: "Whirlpool,Meteora DLMM,Raydium",
      dynamicSwap: "false",
    });
    expect(init?.headers).toEqual({ "x-api-key": "key" });
    expect(swap).toMatchObject({ quoted: 57n, route: "Whirlpool + Raydium" });
    expect(swap.instructions.map(({ programAddress }) => programAddress)).toEqual([
      TOKEN,
      JUPITER_PROGRAM_ADDRESS,
      TOKEN,
    ]);
    expect(swap.lookupTables).toEqual({ [TAKER]: [TOKEN] });
  });

  it("on a fork, uses Raydium's fast-moving pools only when nothing else has a route", async () => {
    const { jupiter, fetch } = client(ANSWER);
    fetch.mockResolvedValueOnce(
      new Response(JSON.stringify({ error: "No routes found" }), { status: 400 }),
    );
    await expect(jupiter.build(request)).resolves.toMatchObject({ quoted: 57n });
    expect(fetch.mock.calls.map(([url]) => url.searchParams.get("dexes"))).toEqual([
      "Whirlpool,Meteora DLMM,Raydium",
      "Whirlpool,Meteora DLMM,Raydium,Raydium CLMM",
    ]);
  });

  it("asks for every venue on mainnet", async () => {
    const { jupiter, fetch } = client(ANSWER);
    await jupiter.build({
      ...request,
      input: nativeToken("solana"),
      output: { ...USDC, chain: "solana" },
    });
    expect(fetch.mock.calls[0]?.[0].searchParams.has("dexes")).toBe(false);
  });

  it("quotes without naming a wallet", async () => {
    const { jupiter, fetch } = client(ANSWER);
    expect(await jupiter.quote({ input: SOL, output: USDC, amount: 1000n })).toBe(57n);
    expect(fetch.mock.calls[0]?.[0].searchParams.get("taker")).toMatch(/^1+$/);
  });

  it("refuses what would not show up as a balance change, and unknown programs", async () => {
    const hostile = [
      instruction(TOKEN, [4, 1]), // Approve
      instruction(TOKEN, [6, 2]), // SetAuthority
      instruction(SYSTEM_PROGRAM_ADDRESS, [1, 0, 0, 0]), // Assign
      instruction(ASSOCIATED_TOKEN_PROGRAM_ADDRESS, [2]), // RecoverNested
      instruction(TAKER, [0]),
    ];
    for (const extra of hostile) {
      const { jupiter } = client({ ...ANSWER, otherInstructions: [extra] });
      await expect(jupiter.build(request)).rejects.toThrow(/does not expect in a swap/);
    }
  });

  it("refuses a swap whose own minimum is below what Hilo asked for", async () => {
    const answer = { ...ANSWER, outAmount: "10000" };
    const { jupiter } = client({ ...answer, otherAmountThreshold: "9900" });
    expect((await jupiter.build(request)).quoted).toBe(10_000n);
    await expect(
      client({ ...answer, otherAmountThreshold: "9899" }).jupiter.build(request),
    ).rejects.toThrow(/more slippage than Hilo asked for/);
  });

  it("refuses an answer for another swap", async () => {
    for (const change of [{ inAmount: "1001" }, { outputMint: TOKEN }, { outAmount: "-1" }]) {
      const { jupiter } = client({ ...ANSWER, ...change });
      await expect(jupiter.build(request)).rejects.toThrow(/does not match the swap/);
    }
  });

  it("explains no route, and gives up on rate limits after three tries", async () => {
    const none = client({ error: "No routes found" }, {}, 400);
    await expect(none.jupiter.build(request)).rejects.toThrow(/no way to swap SOL for USDC/);
    const unknown = client({ error: "Not tradable" }, {}, 400);
    await expect(unknown.jupiter.build(request)).rejects.toBeInstanceOf(NoJupiterRouteError);
    const busy = client({}, {}, 429);
    await expect(busy.jupiter.build(request)).rejects.toThrow(/JUPITER_API_KEY/);
    expect(busy.fetch).toHaveBeenCalledTimes(3);
  });
});

describe("Jupiter prices", () => {
  it("asks for up to 50 mints at once and keeps each price exact", async () => {
    const fetch = vi.fn((_url: URL) =>
      Promise.resolve(
        new Response(
          '{"So11111111111111111111111111111111111111112":{"usdPrice":57.853625934187412,"blockId":454185009,"decimals":9},"MINT2":{"usdPrice":1.2e-7}}',
        ),
      ),
    );
    const jupiter = new JupiterClient(
      {},
      { fetch: fetch as typeof globalThis.fetch, intervalMs: 1 },
    );
    const mints = Array.from({ length: 60 }, (_, i) => `MINT${String(i)}`);
    const prices = await jupiter.usdPrices([
      "So11111111111111111111111111111111111111112",
      ...mints,
    ]);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[0]?.[0].searchParams.get("ids")?.split(",")).toHaveLength(50);
    // Exact text, not a float: 57.853625934187412 would round to …7413.
    expect(prices.get("So11111111111111111111111111111111111111112")).toEqual({
      usd: "57.853625934187412",
      block: 454185009,
    });
    expect(prices.get("MINT2")).toEqual({ usd: "1.2e-7", block: undefined });
    // Missing from the answer: no price, not a failure.
    expect(prices.has("MINT3")).toBe(false);
  });

  it("waits until the window resets after a 429, then gives up with a clear error", async () => {
    const reset = String(Math.ceil(Date.now() / 1_000));
    const limited = (): Response =>
      new Response("{}", { status: 429, headers: { "x-ratelimit-reset": reset } });
    const fetch = vi
      .fn<(url: URL) => Promise<Response>>()
      .mockResolvedValueOnce(limited())
      .mockResolvedValueOnce(new Response('{"A":{"usdPrice":2}}'));
    const jupiter = new JupiterClient(
      {},
      { fetch: fetch as typeof globalThis.fetch, intervalMs: 1 },
    );
    expect((await jupiter.usdPrices(["A"])).get("A")?.usd).toBe("2");

    const always = vi.fn(() => Promise.resolve(limited()));
    const keyed = new JupiterClient({ JUPITER_API_KEY: "key" }, { fetch: always, intervalMs: 1 });
    await expect(keyed.usdPrices(["A"])).rejects.toThrow(
      /limiting requests for your JUPITER_API_KEY/,
    );
    expect(always).toHaveBeenCalledTimes(3);
  });
});
