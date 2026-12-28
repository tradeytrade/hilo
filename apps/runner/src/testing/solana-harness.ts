import { nativeToken, type SolanaAddress } from "@hilo/graph";
import { address, none, some } from "@solana/kit";
import { getMintEncoder, TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { expect, vi } from "vitest";
import { literal, oneActionScript } from "./onchain-harness";
import type { TestRunner } from "./runner";

/** Helpers for the Solana integration tests on Surfpool (test-only). */

export const SOL = nativeToken("solana-fork");

const configured = process.env.SOLANA_MAINNET_RPC_URL ?? "";
/**
 * Where a mainnet fork reads from, or undefined to skip its tests. CI passes an empty value while
 * the secret is not set.
 */
export const FORK_URL = configured === "" ? undefined : configured;

export interface SolanaScriptWallet {
  readonly id: string;
  readonly address: SolanaAddress;
  readonly label: string;
}

/** A call to Surfpool: one of its cheatcodes, e.g. `surfnet_setMint`, or a normal one. */
export async function surfnet(rpcUrl: string, method: string, params: unknown[]): Promise<unknown> {
  const response = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await response.json()) as { error?: { message: string }; result?: unknown };
  if (body.error !== undefined) {
    throw new Error(`${method}: ${body.error.message}`);
  }
  return body.result;
}

/**
 * Copies the pools of the last swap from mainnet again. A fork keeps its first copy, while Jupiter
 * quotes the live market: seconds later a route can name price ranges the old copy is not in
 * ("InvalidTickArraySequence"). The wallet's own accounts stay as they are.
 */
export async function refreshPools(
  rpcUrl: string,
  runner: TestRunner,
  owner: SolanaAddress,
): Promise<void> {
  const swap = runner.ctx.pipeline.store.list().find(({ purpose }) => purpose === "swap");
  const options = { encoding: "jsonParsed", maxSupportedTransactionVersion: 0 };
  const sent = (await surfnet(rpcUrl, "getTransaction", [swap?.hash, options])) as {
    transaction: { message: { accountKeys: { pubkey: string; writable: boolean }[] } };
  };
  const keys = sent.transaction.message.accountKeys
    .filter(({ pubkey, writable }) => writable && pubkey !== owner)
    .map(({ pubkey }) => pubkey);
  const { value } = (await surfnet(rpcUrl, "getMultipleAccounts", [
    keys,
    { encoding: "jsonParsed" },
  ])) as { value: ({ data: { parsed?: { info?: { owner?: string } } } } | null)[] };
  const pools = keys.filter((_, at) => {
    const account = value[at];
    return account !== null && account !== undefined && account.data.parsed?.info?.owner !== owner;
  });
  if (pools.length === 0) {
    throw new Error("The last swap touched no pool.");
  }
  await Promise.all(pools.map((pool) => surfnet(rpcUrl, "surfnet_resetAccount", [pool])));
  // The fork runs up to a second behind mainnet, and a pool refuses to be used before its last trade
  // ("InvalidTimestamp").
  const copiedAt = Math.ceil(Date.now() / 1_000);
  await vi.waitFor(
    async () => {
      expect(await clockOf(rpcUrl)).toBeGreaterThan(copiedAt);
    },
    { timeout: 15_000, interval: 250 },
  );
}

/** The time programs see on a chain, in seconds. */
async function clockOf(rpcUrl: string): Promise<number> {
  const { value } = (await surfnet(rpcUrl, "getAccountInfo", [
    "SysvarC1ock11111111111111111111111111111111",
    { encoding: "base64" },
  ])) as { value: { data: [string, string] } };
  // Slot, epoch start, epoch and leader epoch come first, with 8 bytes each.
  return Number(Buffer.from(value.data[0], "base64").readBigInt64LE(32));
}

/** Puts a Token-2022 mint with 6 decimals on the chain that keeps `basisPoints` of transfers. */
export async function setFeeMint(
  rpcUrl: string,
  mint: SolanaAddress,
  symbol: string,
  basisPoints: number,
): Promise<void> {
  const authority = address(mint);
  const fee = { epoch: 0n, maximumFee: 1_000_000_000n, transferFeeBasisPoints: basisPoints };
  const data = getMintEncoder().encode({
    mintAuthority: some(authority),
    supply: 0n,
    decimals: 6,
    isInitialized: true,
    freezeAuthority: none(),
    extensions: some([
      {
        __kind: "TransferFeeConfig",
        transferFeeConfigAuthority: authority,
        withdrawWithheldAuthority: authority,
        withheldAmount: 0n,
        olderTransferFee: fee,
        newerTransferFee: fee,
      },
      {
        __kind: "TokenMetadata",
        updateAuthority: some(authority),
        mint: authority,
        name: symbol,
        symbol,
        uri: "",
        additionalMetadata: new Map(),
      },
    ]),
  });
  await surfnet(rpcUrl, "surfnet_setAccount", [
    mint,
    {
      lamports: 10_000_000,
      owner: TOKEN_2022_PROGRAM_ADDRESS,
      data: Buffer.from(Uint8Array.from(data)).toString("hex"),
    },
  ]);
}

export function solanaWallet(runner: TestRunner, label: string): SolanaScriptWallet {
  const { id, address: owner } = runner.ctx.wallets.getSolana(
    runner.ctx.wallets.create(label, "solana").id,
  );
  return { id, address: owner, label };
}

export function solanaWalletLiteral(wallet: SolanaScriptWallet): unknown {
  return literal({ type: "wallet", value: { family: "solana", ...wallet } });
}

/** A one-action script whose default network is the Solana fork. */
export function solanaScript(
  id: string,
  type: string,
  literals: Record<string, unknown>,
  config: Record<string, unknown> = {},
): unknown {
  return {
    ...(oneActionScript(id, type, literals, config) as Record<string, unknown>),
    settings: { chainDefault: "solana-fork" },
  };
}
