import { wethAbi, type V3Deployment } from "@hilo/chain";
import { TEST_TOKEN_KIND, testTokenAbi, testTokenBytecode } from "@hilo/chain/testing";
import {
  encodeValue,
  nativeToken,
  type ChainKey,
  type EvmTokenRef,
  type TypedValue,
} from "@hilo/graph";
import type { RunEvent, RunStatus } from "@hilo/engine";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  type Address,
  type Chain,
  type Hex,
  type PublicClient,
} from "viem";
import { foundry } from "viem/chains";
import type { ConfirmationMessage } from "../tx/confirmations";
import { TEST_PASSWORD, type TestRunner } from "./runner";

/**
 * Helpers for the on-chain integration tests (test-only). Setup transactions come from anvil's
 * first dev account, which anvil unlocks itself: no private key is held or used here.
 */
export const DEV_ACCOUNT: Address = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

export function anvilClients(
  rpcUrl: string,
  chain: Chain = foundry,
): {
  publicClient: PublicClient;
  dev: ReturnType<typeof createWalletClient>;
} {
  const transport = http(rpcUrl);
  return {
    publicClient: createPublicClient({ chain, transport }),
    dev: createWalletClient({ chain, transport, account: DEV_ACCOUNT }),
  };
}

export async function anvilRpc(
  client: PublicClient,
  method: string,
  params: unknown[] = [],
): Promise<unknown> {
  return client.request({ method, params } as never);
}

/** Deploys a test token from the dev account, which holds the whole supply. */
export async function deployTestToken(
  rpcUrl: string,
  kind: keyof typeof TEST_TOKEN_KIND,
  symbol: string,
  supply = 10n ** 27n,
  chain: Chain = foundry,
): Promise<EvmTokenRef & { address: Address }> {
  const { publicClient, dev } = anvilClients(rpcUrl, chain);
  const hash = await dev.deployContract({
    abi: testTokenAbi,
    bytecode: testTokenBytecode,
    args: [`${symbol} test token`, symbol, TEST_TOKEN_KIND[kind], supply],
    account: DEV_ACCOUNT,
    chain,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.contractAddress === null || receipt.contractAddress === undefined) {
    throw new Error("The test token was not deployed.");
  }
  return {
    family: "evm",
    chainId: chain.id,
    address: receipt.contractAddress,
    symbol,
    decimals: 18,
  };
}

/** Sends test tokens from the dev account. */
export async function giveTokens(
  rpcUrl: string,
  token: Address,
  to: Address,
  amount: bigint,
): Promise<void> {
  const { publicClient, dev } = anvilClients(rpcUrl);
  const hash = await dev.writeContract({
    address: token,
    abi: testTokenAbi,
    functionName: "transfer",
    args: [to, amount],
    account: DEV_ACCOUNT,
    chain: foundry,
  });
  await publicClient.waitForTransactionReceipt({ hash });
}

const npmAbi = parseAbi([
  "function createAndInitializePoolIfNecessary(address token0, address token1, uint24 fee, uint160 sqrtPriceX96) payable returns (address pool)",
  "struct MintParams { address token0; address token1; uint24 fee; int24 tickLower; int24 tickUpper; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; address recipient; uint256 deadline; }",
  "function mint(MintParams params) payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
]);
const factoryAbi = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address pool)",
]);

function sqrt(value: bigint): bigint {
  if (value < 2n) {
    return value;
  }
  let x = value;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + value / x) / 2n;
  }
  return x;
}

/**
 * Creates a full-range 0.3 % Uniswap V3 pool of `token` against WETH on a Base fork, priced at
 * `tokensPerEth`, with `eth` of liquidity on the WETH side. Returns the pool's address.
 */
export async function createPool(
  rpcUrl: string,
  dex: V3Deployment,
  token: Address,
  eth: bigint,
  tokensPerEth: bigint,
): Promise<Address> {
  const { publicClient, dev } = anvilClients(rpcUrl);
  const send = async (hash: Hex, what: string): Promise<void> => {
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    if (receipt.status !== "success") {
      throw new Error(`Pool setup failed: ${what} reverted (gas used ${String(receipt.gasUsed)}).`);
    }
  };
  const fee = 3000;
  const wethFirst = dex.wrappedNative.toLowerCase() < token.toLowerCase();
  const [token0, token1] = wethFirst ? [dex.wrappedNative, token] : [token, dex.wrappedNative];
  // price = token1 per token0, both with 18 decimals; sqrtPriceX96 = sqrt(price) * 2^96.
  const sqrtPriceX96 = wethFirst ? sqrt(tokensPerEth << 192n) : sqrt((1n << 192n) / tokensPerEth);
  const tokens = eth * tokensPerEth;
  // A fixed, generous gas limit: estimates on a fork can come out short for first-time storage.
  const options = { account: DEV_ACCOUNT, chain: foundry, gas: 6_000_000n } as const;
  await send(
    await dev.writeContract({
      ...options,
      address: dex.wrappedNative,
      abi: wethAbi,
      functionName: "deposit",
      value: eth,
    }),
    "wrapping ETH",
  );
  await send(
    await dev.writeContract({
      ...options,
      address: dex.wrappedNative,
      abi: wethAbi,
      functionName: "approve",
      args: [dex.positionManager, eth],
    }),
    "approving WETH",
  );
  await send(
    await dev.writeContract({
      ...options,
      address: token,
      abi: testTokenAbi,
      functionName: "approve",
      args: [dex.positionManager, tokens],
    }),
    "approving the token",
  );
  await send(
    await dev.writeContract({
      ...options,
      address: dex.positionManager,
      abi: npmAbi,
      functionName: "createAndInitializePoolIfNecessary",
      args: [token0, token1, fee, sqrtPriceX96],
    }),
    "creating the pool",
  );
  const block = await publicClient.getBlock();
  await send(
    await dev.writeContract({
      ...options,
      address: dex.positionManager,
      abi: npmAbi,
      functionName: "mint",
      args: [
        {
          token0,
          token1,
          fee,
          tickLower: -887_220,
          tickUpper: 887_220,
          amount0Desired: wethFirst ? eth : tokens,
          amount1Desired: wethFirst ? tokens : eth,
          amount0Min: 0n,
          amount1Min: 0n,
          recipient: DEV_ACCOUNT,
          deadline: block.timestamp + 600n,
        },
      ],
    }),
    "adding liquidity",
  );
  return publicClient.readContract({
    address: dex.factory,
    abi: factoryAbi,
    functionName: "getPool",
    args: [token0, token1, fee],
  });
}

/** Makes `token` refuse sells into `pool` (the honeypot test token only). */
export async function setTrap(rpcUrl: string, token: Address, pool: Address): Promise<void> {
  const { publicClient, dev } = anvilClients(rpcUrl);
  const hash = await dev.writeContract({
    address: token,
    abi: testTokenAbi,
    functionName: "setTrap",
    args: [pool],
    account: DEV_ACCOUNT,
    chain: foundry,
  });
  await publicClient.waitForTransactionReceipt({ hash });
}

export interface Confirmations {
  /** Every confirmation the runner asked for. */
  readonly asked: { title: string; stepUp: string | undefined; lines: [string, string][] }[];
  /** "approve" answers each with the password; "decline" declines; "wait" leaves them open. */
  answer: "approve" | "decline" | "wait";
}

/** Answers the runner's confirmations as a user would, with the vault password for step-up. */
export function answerConfirmations(
  runner: TestRunner,
  password: string = TEST_PASSWORD,
): Confirmations {
  const state: Confirmations = { asked: [], answer: "approve" };
  runner.ctx.hub.add({
    send: (data) => {
      const message = JSON.parse(data) as ConfirmationMessage | { type: string };
      if (message.type !== "confirm") {
        return;
      }
      const { request } = message as Extract<ConfirmationMessage, { type: "confirm" }>;
      state.asked.push({
        title: request.title,
        stepUp: request.stepUp,
        lines: request.lines.map(([key, value]) => [key, value]),
      });
      if (state.answer === "wait") {
        return;
      }
      void runner.ctx.broker
        .decide(request.id, {
          approve: state.answer === "approve",
          digest: request.digest,
          password,
        })
        .catch(() => undefined);
    },
  });
  return state;
}

/** Long enough for a swap on a fork whose upstream RPC is slow or limits requests. */
const FINISH_WITHIN_MS = 150_000;

function eventsText(events: readonly RunEvent[]): string {
  return JSON.stringify(events, (_key, value: unknown) =>
    typeof value === "bigint" ? value.toString() : value,
  );
}

/** Collects run events, and waits for a run to finish. */
export function watchRuns(runner: TestRunner): {
  events: RunEvent[];
  finished: (runId: string) => Promise<{ status: RunStatus; message: string | undefined }>;
} {
  const events: RunEvent[] = [];
  const waiting = new Map<string, (event: RunEvent) => void>();
  runner.ctx.hub.add({
    send: (data) => {
      const message = JSON.parse(data) as { type: string; event?: RunEvent };
      if (message.type !== "run" || message.event === undefined) {
        return;
      }
      events.push(message.event);
      if (message.event.type === "run:finished") {
        waiting.get(message.event.runId)?.(message.event);
      }
    },
  });
  return {
    events,
    finished: (runId) => {
      const done = events.find((event) => event.runId === runId && event.type === "run:finished");
      return new Promise((resolve, reject) => {
        // Sooner than the test's own timeout, which would not say where the run was.
        const timer = setTimeout(() => {
          const last = events.filter((event) => event.runId === runId).slice(-5);
          reject(new Error(`The run did not finish in time. Last events: ${eventsText(last)}`));
        }, FINISH_WITHIN_MS);
        const settle = (event: RunEvent): void => {
          if (event.type === "run:finished") {
            clearTimeout(timer);
            resolve({ status: event.status, message: event.error?.message });
          }
        };
        if (done !== undefined) {
          settle(done);
        } else {
          waiting.set(runId, settle);
        }
      });
    },
  };
}

export interface ScriptWallet {
  readonly id: string;
  readonly address: Address;
  readonly label: string;
}

/** A literal value for a node's input pin, in the graph's JSON form. */
export function literal(value: TypedValue): unknown {
  return encodeValue(value).value;
}

/** A one-action script on the local fork: on run → `action` (whose inputs are literals). */
export function oneActionScript(
  id: string,
  type: string,
  literals: Record<string, unknown>,
  config: Record<string, unknown> = {},
  chainDefault: ChainKey = "anvil-base-fork",
): unknown {
  return {
    schemaVersion: 1,
    id,
    name: id,
    settings: { chainDefault },
    nodes: [
      { id: "start", type: "trigger.onRun", position: { x: 0, y: 0 } },
      { id: "act", type, position: { x: 200, y: 0 }, config, literals },
    ],
    edges: [{ id: "e1", from: { node: "start", pin: "exec" }, to: { node: "act", pin: "exec" } }],
  };
}

export function walletLiteral(wallet: ScriptWallet): unknown {
  return literal({ type: "wallet", value: wallet });
}

export const ETH = nativeToken("anvil-base-fork");
