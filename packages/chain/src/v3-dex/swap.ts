import { encodeFunctionData, getAddress, type Address, type Hex, type PublicClient } from "viem";
import { ChainError, ranOutOfGas, revertReason } from "../errors";
import { quoterV2Abi, swapRouter02Abi } from "./abis";
import { contractsOf, type V3Deployment } from "./deployments";

/** SwapRouter02's placeholder for "the router itself", used before unwrapping WETH. */
const ROUTER_ITSELF = getAddress("0x0000000000000000000000000000000000000002");

export type SwapToken = Address | "native";

export interface Quote {
  readonly fee: number;
  readonly amountOut: bigint;
}

/** No pool can take this trade. The message has no symbols: whoever knows them says it better. */
export class NoRouteError extends ChainError {
  constructor(message: string) {
    super(message);
    this.name = "NoRouteError";
  }
}

/** The ERC-20 that stands for a token in a pool: the wrapped coin (e.g. WETH) for the native one. */
export function poolToken(token: SwapToken, deployment: V3Deployment): Address {
  return token === "native" ? deployment.wrappedNative : token;
}

/**
 * Asks QuoterV2 for every fee tier and keeps the best. A tier without a pool (or without
 * liquidity) reverts and is skipped. A request that fails is not "no pool": it is thrown, because
 * the best pool could be the one that did not answer, and the minimum received comes from this quote.
 */
export async function bestQuote(
  client: PublicClient,
  deployment: V3Deployment,
  tokenIn: SwapToken,
  tokenOut: SwapToken,
  amountIn: bigint,
): Promise<Quote> {
  let failed: Error | undefined;
  const quotes = await Promise.all(
    deployment.feeTiers.map(async (fee): Promise<Quote | undefined> => {
      try {
        const { result } = await client.simulateContract({
          address: deployment.quoterV2,
          abi: quoterV2Abi,
          functionName: "quoteExactInputSingle",
          args: [
            {
              tokenIn: poolToken(tokenIn, deployment),
              tokenOut: poolToken(tokenOut, deployment),
              amountIn,
              fee,
              sqrtPriceLimitX96: 0n,
            },
          ],
        });
        return { fee, amountOut: result[0] };
      } catch (error) {
        if (revertReason(error) === undefined && !ranOutOfGas(error)) {
          failed = error instanceof Error ? error : new Error(String(error));
        }
        return undefined;
      }
    }),
  );
  if (failed !== undefined) {
    throw failed;
  }
  const best = quotes
    .filter((quote): quote is Quote => quote !== undefined && quote.amountOut > 0n)
    .reduce<Quote | undefined>(
      (top, quote) => (top === undefined || quote.amountOut > top.amountOut ? quote : top),
      undefined,
    );
  if (best === undefined) {
    throw new NoRouteError(
      `${deployment.venue} has no pool with liquidity for this pair on this network. Try another token or network.`,
    );
  }
  return best;
}

/** The smallest acceptable output for a slippage tolerance, in hundredths of a percent. */
export function minimumOut(amountOut: bigint, slippagePct: number): bigint {
  const basisPoints = BigInt(Math.round(slippagePct * 100));
  return (amountOut * (10_000n - basisPoints)) / 10_000n;
}

export interface SwapCall {
  readonly to: Address;
  readonly data: Hex;
  readonly value: bigint;
}

/**
 * One SwapRouter02 call: `multicall(deadline, …)` around `exactInputSingle`. The native coin goes
 * in as `value` (the router wraps it); for native out the router receives WETH and unwraps it to
 * the recipient, with the same minimum.
 */
export function buildSwap(options: {
  readonly deployment: V3Deployment;
  readonly tokenIn: SwapToken;
  readonly tokenOut: SwapToken;
  readonly fee: number;
  readonly amountIn: bigint;
  readonly amountOutMinimum: bigint;
  readonly recipient: Address;
  /** Unix seconds after which the swap reverts. */
  readonly deadline: bigint;
}): SwapCall {
  const { deployment, tokenIn, tokenOut } = options;
  const nativeOut = tokenOut === "native";
  const calls: Hex[] = [
    encodeFunctionData({
      abi: swapRouter02Abi,
      functionName: "exactInputSingle",
      args: [
        {
          tokenIn: poolToken(tokenIn, deployment),
          tokenOut: poolToken(tokenOut, deployment),
          fee: options.fee,
          recipient: nativeOut ? ROUTER_ITSELF : options.recipient,
          amountIn: options.amountIn,
          amountOutMinimum: options.amountOutMinimum,
          sqrtPriceLimitX96: 0n,
        },
      ],
    }),
  ];
  if (nativeOut) {
    calls.push(
      encodeFunctionData({
        abi: swapRouter02Abi,
        functionName: "unwrapWETH9",
        args: [options.amountOutMinimum, options.recipient],
      }),
    );
  }
  return {
    to: deployment.router,
    data: encodeFunctionData({
      abi: swapRouter02Abi,
      functionName: "multicall",
      args: [options.deadline, calls],
    }),
    value: tokenIn === "native" ? options.amountIn : 0n,
  };
}

/**
 * Why a deployment cannot be used on this network, or undefined when all is well: every contract
 * must have bytecode, and the router must name the factory and wrapped coin Hilo has on record.
 */
export async function deploymentProblem(
  client: PublicClient,
  deployment: V3Deployment,
): Promise<string | undefined> {
  const codes = await Promise.all(
    contractsOf(deployment).map(async ([name, address]) => {
      const code = await client.getCode({ address });
      return code === undefined || code === "0x" ? name : undefined;
    }),
  );
  const missing = codes.filter((name) => name !== undefined);
  if (missing.length > 0) {
    return `no code at its ${missing.join(", ")}`;
  }
  const router = { address: deployment.router, abi: swapRouter02Abi } as const;
  const [factory, wrapped] = await Promise.all([
    client.readContract({ ...router, functionName: "factory" }),
    client.readContract({ ...router, functionName: "WETH9" }),
  ]);
  return factory !== deployment.factory
    ? "its router uses another factory"
    : wrapped !== deployment.wrappedNative
      ? "its router uses another wrapped coin"
      : undefined;
}
