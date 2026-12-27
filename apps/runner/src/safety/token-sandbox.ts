import {
  bestQuote,
  buildSwap,
  NoRouteError,
  revertReason,
  startAnvil,
  type AnvilInstance,
  type V3Deployment,
} from "@hilo/chain";
import { randomBytes } from "node:crypto";
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  erc20Abi,
  formatEther,
  getAddress,
  hexToBigInt,
  http,
  keccak256,
  parseAbi,
  parseEther,
  toFunctionSelector,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import type { NetworkCoin, TokenFindings } from "./risk-score";

/** How much ETH (or as much of another coin) the round trip spends. Small, so thin testnet pools still answer. */
export const PROBE_SPEND = parseEther("0.01");

const factoryAbi = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address pool)",
]);
const ownerAbi = parseAbi(["function owner() view returns (address)"]);

/**
 * Where proxies keep their implementation's address, computed rather than copied: ERC-1967
 * (keccak256("eip1967.proxy.implementation") - 1), and the older ZeppelinOS slot that USDC uses.
 */
const IMPLEMENTATION_SLOTS = [
  toHex(hexToBigInt(keccak256(toHex("eip1967.proxy.implementation"))) - 1n, { size: 32 }),
  keccak256(toHex("org.zeppelinos.proxy.implementation")),
];

/** Owner functions that can hurt holders, found by their selectors in the token's code. */
const POWERS: readonly { readonly what: string; readonly signatures: readonly string[] }[] = [
  { what: "mint new tokens", signatures: ["mint(address,uint256)", "mint(uint256)"] },
  { what: "pause transfers", signatures: ["pause()"] },
  {
    what: "block holders from selling",
    signatures: [
      "blacklist(address)",
      "addToBlacklist(address)",
      "setBlacklist(address,bool)",
      "setBots(address[])",
    ],
  },
  {
    what: "change the fees",
    signatures: ["setFee(uint256)", "setFees(uint256,uint256)", "setTaxFee(uint256)"],
  },
  { what: "cap how much can be sold", signatures: ["setMaxTxAmount(uint256)"] },
];

/** Addresses that mean "nobody owns it". */
const RENOUNCED = new Set([zeroAddress, getAddress("0x000000000000000000000000000000000000dEaD")]);

/** PUSH4 <selector>: how a dispatcher compares selectors. A heuristic, so worded "may". */
function powersIn(code: Hex): string[] {
  const text = code.toLowerCase();
  return POWERS.filter(({ signatures }) =>
    signatures.some((signature) => text.includes(`63${toFunctionSelector(signature).slice(2)}`)),
  ).map(({ what }) => what);
}

/** The pools' short revert codes, in words. */
const POOL_CODES: Readonly<Record<string, string>> = {
  STF: "the token refused to move into the pool",
  IIA: "the pool received less than it was sent",
  TF: "the token refused the transfer",
};

function why(error: unknown): string {
  const reason = revertReason(error);
  return reason === undefined ? "the transaction reverted" : (POOL_CODES[reason] ?? reason);
}

/**
 * Trades a token for real, but on a throwaway local fork of the network that is started for the
 * check and stopped after it. The trader is a random address the fork lets anyone send from
 * (impersonation): no key exists, and nothing reaches the real network. ADR-0021.
 */
export class TokenSandbox {
  readonly #client: PublicClient;
  readonly #trader: Address = getAddress(toHex(randomBytes(20)));

  private constructor(
    private readonly anvil: AnvilInstance,
    private readonly dex: V3Deployment,
  ) {
    this.#client = createPublicClient({ transport: http(anvil.rpcUrl) });
  }

  /** Forks `sourceUrl` at its latest block on a free local port. Always `close()` it. */
  static async open(sourceUrl: string, dex: V3Deployment): Promise<TokenSandbox> {
    const anvil = await startAnvil({ forkUrl: sourceUrl, startupTimeoutMs: 60_000 });
    return new TokenSandbox(anvil, dex);
  }

  close(): Promise<void> {
    return this.anvil.stop();
  }

  async #rpc(method: string, params: unknown[]): Promise<void> {
    await this.#client.request({ method, params } as never);
  }

  /**
   * Sends from the impersonated trader on the throwaway fork, and waits for the receipt. It runs
   * as a call first: a transaction that would revert throws with its reason instead of being sent
   * (anvil may leave it unmined, and the wait would never end).
   */
  async #send(to: Address, data: Hex, value = 0n): Promise<{ ok: boolean; gasCost: bigint }> {
    await this.#client.call({ account: this.#trader, to, data, value });
    const wallet = createWalletClient({ transport: http(this.anvil.rpcUrl) });
    const hash = await wallet.sendTransaction({
      account: this.#trader,
      chain: null,
      to,
      data,
      value,
      // Gas on the throwaway fork costs nothing; a tight estimate could revert a taxed transfer.
      gas: 5_000_000n,
    });
    const receipt = await this.#client.waitForTransactionReceipt({ hash, timeout: 30_000 });
    return {
      ok: receipt.status === "success",
      gasCost: receipt.gasUsed * receipt.effectiveGasPrice,
    };
  }

  #tokenBalance(token: Address, owner: Address): Promise<bigint> {
    return this.#client.readContract({
      address: token,
      abi: erc20Abi,
      functionName: "balanceOf",
      args: [owner],
    });
  }

  async #deadline(): Promise<bigint> {
    const block = await this.#client.getBlock();
    return block.timestamp + 600n;
  }

  async #owner(token: Address): Promise<string | undefined> {
    try {
      const owner = await this.#client.readContract({
        address: token,
        abi: ownerAbi,
        functionName: "owner",
      });
      return RENOUNCED.has(getAddress(owner)) ? undefined : owner;
    } catch {
      return undefined;
    }
  }

  async #poolNative(token: Address, fee: number): Promise<number | undefined> {
    const pool = await this.#client.readContract({
      address: this.dex.factory,
      abi: factoryAbi,
      functionName: "getPool",
      args: [this.dex.wrappedNative, token, fee],
    });
    if (pool === zeroAddress) {
      return undefined;
    }
    return Number(formatEther(await this.#tokenBalance(this.dex.wrappedNative, pool)));
  }

  /** Buys, transfers and sells `token`, and reads what its contract allows its owner to do. */
  async check(token: Address, coin: NetworkCoin): Promise<TokenFindings> {
    const spend = PROBE_SPEND * BigInt(coin.scale);
    const code = (await this.#client.getCode({ address: token })) ?? "0x";
    const slots = await Promise.all(
      IMPLEMENTATION_SLOTS.map((slot) => this.#client.getStorageAt({ address: token, slot })),
    );
    const implementation = slots.find((value) => value !== undefined && hexToBigInt(value) !== 0n);
    const upgradeable = implementation !== undefined;
    // A proxy's own code only forwards: the owner's powers are in the implementation's code.
    const logic = upgradeable
      ? ((await this.#client.getCode({ address: getAddress(`0x${implementation.slice(-40)}`) })) ??
        "0x")
      : code;
    const base = {
      coin,
      owner: await this.#owner(token),
      powers: powersIn(logic),
      upgradeable,
    };
    const fail = (failure: string, bought = false): TokenFindings => ({
      ...base,
      bought,
      sold: false,
      failure,
      buyTaxPct: 0,
      sellTaxPct: 0,
      poolNative: undefined,
    });
    if (code === "0x") {
      return fail("there is no contract at this address");
    }

    await this.#rpc("anvil_setBalance", [
      this.#trader,
      toHex(parseEther("100") * BigInt(coin.scale)),
    ]);
    await this.#rpc("anvil_impersonateAccount", [this.#trader]);

    // Buy.
    let buyQuote;
    try {
      buyQuote = await bestQuote(this.#client, this.dex, "native", token, spend);
    } catch (error) {
      return fail(
        error instanceof NoRouteError ? `no ${this.dex.venue} pool has liquidity` : why(error),
      );
    }
    const poolNative = await this.#poolNative(token, buyQuote.fee);
    const buy = buildSwap({
      deployment: this.dex,
      tokenIn: "native",
      tokenOut: token,
      fee: buyQuote.fee,
      amountIn: spend,
      amountOutMinimum: 0n,
      recipient: this.#trader,
      deadline: await this.#deadline(),
    });
    try {
      if (!(await this.#send(buy.to, buy.data, buy.value)).ok) {
        return { ...fail("the purchase reverted"), poolNative };
      }
    } catch (error) {
      return { ...fail(why(error)), poolNative };
    }
    const got = await this.#tokenBalance(token, this.#trader);
    const buyTaxPct = percentLost(buyQuote.amountOut, got);
    if (got === 0n) {
      return { ...fail("the purchase delivered nothing"), poolNative, buyTaxPct: 100 };
    }

    // A plain transfer of a tenth: a fee here is a sell tax too, and V3 pools cannot sell it.
    const probe = got / 10n;
    const friend = getAddress(toHex(randomBytes(20)));
    let transferTaxPct = 0;
    try {
      if ((await this.#send(token, encodeTransfer(friend, probe))).ok) {
        transferTaxPct = percentLost(probe, await this.#tokenBalance(token, friend));
      }
    } catch {
      // Transfers that revert show up in the sale below.
    }

    // Sell the rest back.
    const selling = await this.#tokenBalance(token, this.#trader);
    const bought = { ...base, bought: true, buyTaxPct, poolNative };
    let sellQuote;
    try {
      sellQuote = await bestQuote(this.#client, this.dex, token, "native", selling);
    } catch (error) {
      return {
        ...bought,
        sold: false,
        failure: error instanceof NoRouteError ? "no pool will buy it back" : why(error),
        sellTaxPct: transferTaxPct,
      };
    }
    const sell = buildSwap({
      deployment: this.dex,
      tokenIn: token,
      tokenOut: "native",
      fee: sellQuote.fee,
      amountIn: selling,
      amountOutMinimum: 0n,
      recipient: this.#trader,
      deadline: await this.#deadline(),
    });
    const before = await this.#client.getBalance({ address: this.#trader });
    try {
      const approved = await this.#send(token, encodeApprove(this.dex.router, selling));
      const sold = await this.#send(sell.to, sell.data);
      if (!sold.ok) {
        throw new Error("the sale reverted");
      }
      const after = await this.#client.getBalance({ address: this.#trader });
      const received = after - before + approved.gasCost + sold.gasCost;
      return {
        ...bought,
        sold: true,
        failure: undefined,
        sellTaxPct: Math.max(transferTaxPct, percentLost(sellQuote.amountOut, received)),
      };
    } catch (error) {
      return {
        ...bought,
        sold: false,
        failure:
          transferTaxPct >= 1
            ? `it takes ${transferTaxPct.toFixed(1)} % on every transfer, and ${this.dex.venue} pools refuse such tokens`
            : why(error),
        sellTaxPct: transferTaxPct,
      };
    }
  }
}

function percentLost(expected: bigint, got: bigint): number {
  if (expected === 0n) {
    return 0;
  }
  // In basis points first, so the division stays in bigint.
  return Number(((expected - got) * 10_000n) / expected) / 100;
}

function encodeTransfer(to: Address, amount: bigint): Hex {
  return encodeErc20("transfer", to, amount);
}

function encodeApprove(spender: Address, amount: bigint): Hex {
  return encodeErc20("approve", spender, amount);
}

function encodeErc20(functionName: "transfer" | "approve", to: Address, amount: bigint): Hex {
  return encodeFunctionData({ abi: erc20Abi, functionName, args: [to, amount] });
}
