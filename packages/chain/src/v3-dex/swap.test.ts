import { createPublicClient, custom, encodeFunctionResult, type PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import { quoterV2Abi } from "./abis";
import { V3_DEXES } from "./deployments";
import { NoRouteError, bestQuote } from "./swap";

const dex = V3_DEXES.base!;
const TOKEN = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

type Answer = { readonly out: bigint } | { readonly code: number; readonly message: string };

/** An RPC whose quoter gives these answers, one per fee tier and in their order. */
function quoting(answers: readonly Answer[]): PublicClient {
  let next = 0;
  return createPublicClient({
    transport: custom(
      {
        request: () => {
          const answer = answers[next++ % answers.length]!;
          return "out" in answer
            ? Promise.resolve(
                encodeFunctionResult({
                  abi: quoterV2Abi,
                  functionName: "quoteExactInputSingle",
                  result: [answer.out, 0n, 0, 0n],
                }),
              )
            : Promise.reject(Object.assign(new Error(answer.message), answer));
        },
      },
      { retryCount: 0 },
    ),
  });
}
const quote = (answers: readonly Answer[]) =>
  bestQuote(quoting(answers), dex, "native", TOKEN, 10n ** 18n);
const noPool: Answer = { code: 3, message: "execution reverted" };
const padded = (answers: readonly Answer[]): Answer[] =>
  dex.feeTiers.map((_, i) => answers[i] ?? noPool);

describe("bestQuote", () => {
  it("keeps the best tier, and skips those without a pool", async () => {
    expect(await quote(padded([noPool, { out: 5n }, { out: 9n }]))).toEqual({
      fee: dex.feeTiers[2],
      amountOut: 9n,
    });
    await expect(quote(padded([]))).rejects.toBeInstanceOf(NoRouteError);
  });

  it("skips a pool too thin to quote", async () => {
    const thin = { code: -32000, message: "out of gas" };
    expect((await quote(padded([thin, { out: 5n }]))).amountOut).toBe(5n);
  });

  // The minimum received comes from this quote: a poor pool must never win because the RPC failed.
  it.each([
    { code: -32603, message: "Internal error" },
    { code: -32000, message: "header not found" },
    { code: -32005, message: "limit exceeded" },
  ])("gives no quote when a tier's request fails ($message)", async (failure) => {
    const error: unknown = await quote(padded([failure, { out: 5n }])).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(NoRouteError);
  });
});
