import { MAINNET_OFF } from "../mainnet-gate";
import { nativeToken, type SolanaAddress } from "@hilo/graph";
import { address, none, some } from "@solana/kit";
import { getMintEncoder, TOKEN_2022_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findSurfpool, startSurfpool, type SurfpoolInstance } from "../surfpool-process";
import { SolanaClients } from "./solana-clients";

/** Public sample addresses (the Solana cookbook's derivation vector): never funded for real. */
const ALICE = "5vftMkHL72JaJG6ExQfGAsT2uGVHpRR7oTNUPMs68Y2N" as SolanaAddress;
const PLAIN_MINT = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
const RICH_MINT = "7QPgyQwNLqnoSwHEuK8wKy2Y3Ani6EHoZRihTuWkwxbc" as SolanaAddress;
const HOOK_MINT = "5aE8UprEEWtpVskhxo3f8ETco2kVKiZT9SS3D5Lcg8s2" as SolanaAddress;
const AUTHORITY = "5n6afo6LZmzH1J4R38ZCaNSwaztLjd48nWwToLQkCHxp" as SolanaAddress;

async function cheat(url: string, method: string, params: unknown[]): Promise<void> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await response.json()) as { error?: { message: string } };
  if (body.error !== undefined) {
    throw new Error(`${method}: ${body.error.message}`);
  }
}

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString("hex");

describe.skipIf(findSurfpool() === undefined)("Solana clients on a local Surfpool", () => {
  let surfpool: SurfpoolInstance;
  let clients: SolanaClients;

  beforeAll(async () => {
    surfpool = await startSurfpool();
    clients = new SolanaClients({ HILO_SOLANA_FORK_RPC_URL: surfpool.rpcUrl });
  }, 90_000);

  afterAll(async () => {
    await surfpool.stop();
  });

  it("accepts Surfpool as the fork once every program Hilo uses is there", async () => {
    await expect(clients.client("solana-fork")).resolves.toBeDefined();
  });

  it("refuses Surfpool configured as devnet: its genesis hash is not devnet's", async () => {
    const wrong = new SolanaClients({ SOLANA_DEVNET_RPC_URL: surfpool.rpcUrl });
    await expect(wrong.client("solana-devnet")).rejects.toThrow(
      /serves another cluster .*SOLANA_DEVNET_RPC_URL/,
    );
  });

  it("refuses mainnet while it is off, and explains an unreachable fork", async () => {
    expect(() => clients.config("solana")).toThrow(MAINNET_OFF);
    const down = new SolanaClients({ HILO_SOLANA_FORK_RPC_URL: "http://127.0.0.1:1" });
    await expect(down.client("solana-fork")).rejects.toThrow(/pnpm start --solana/);
  });

  it("funds a wallet with SOL and reads it back", async () => {
    const sol = nativeToken("solana-fork");
    expect((await clients.balanceOf(ALICE, sol)).raw).toBe(0n);
    const funded = await clients.fundOnFork(ALICE, 3n);
    expect(funded).toMatchObject({ raw: 3_000_000_000n, decimals: 9 });
  });

  it("describes an SPL Token mint from the chain, with its address as symbol", async () => {
    await cheat(surfpool.rpcUrl, "surfnet_setMint", [
      PLAIN_MINT,
      { decimals: 6 },
      TOKEN_PROGRAM_ADDRESS,
    ]);
    const info = await clients.mintInfo("solana-fork", PLAIN_MINT);
    expect(info.token).toEqual({
      family: "solana",
      chain: "solana-fork",
      address: PLAIN_MINT,
      symbol: "GcXb…DBBv",
      decimals: 6,
      program: "token",
    });
    expect(info.transferHook).toBe(false);
    expect(info.transferFee).toBeUndefined();
    expect((await clients.balanceOf(ALICE, info.token)).raw).toBe(0n);
    const funded = await clients.fundTokenOnFork(ALICE, info.token, 1_500_000n);
    expect(funded.raw).toBe(1_500_000n);
  });

  it("reads many wallets' balances in a few requests, and shares one refresh", async () => {
    const BOB = "Ff8wK9ZDQwzY3qT5W6jtqz3S3L8ACAiyDZY3SFGoyzYr" as SolanaAddress;
    await clients.fundOnFork(BOB, 2n);
    const before = clients.endpoint("solana-fork").sent;
    const [first, second] = await Promise.all([
      clients.walletBalances("solana-fork", [ALICE, BOB]),
      clients.walletBalances("solana-fork", [ALICE, BOB]),
    ]);
    expect(second).toBe(first);
    expect(first[1]?.sol.raw).toBe(2_000_000_000n);
    // One read for both SOL balances, then each wallet's token list (both programs), then the
    // mints and their metadata together.
    expect(clients.endpoint("solana-fork").sent - before).toBeLessThanOrEqual(6);
    // Within a few seconds the panel asks again for free; a transaction makes it read again.
    await clients.walletBalances("solana-fork", [ALICE, BOB]);
    const cached = clients.endpoint("solana-fork").sent;
    clients.forgetBalances();
    await clients.walletBalances("solana-fork", [ALICE, BOB]);
    expect(clients.endpoint("solana-fork").sent).toBeGreaterThan(cached);
    expect(clients.endpoint("solana-fork")).toMatchObject({ kind: "local", limited: 0 });
  });

  it("reads a Token-2022 mint's own metadata, transfer fee and transfer hook", async () => {
    const authority = address(AUTHORITY);
    const mint = (transferHook: boolean): Uint8Array =>
      Uint8Array.from(
        getMintEncoder().encode({
          mintAuthority: some(authority),
          supply: 0n,
          decimals: 9,
          isInitialized: true,
          freezeAuthority: none(),
          extensions: some([
            {
              __kind: "TransferFeeConfig",
              transferFeeConfigAuthority: authority,
              withdrawWithheldAuthority: authority,
              withheldAmount: 0n,
              olderTransferFee: { epoch: 0n, maximumFee: 0n, transferFeeBasisPoints: 0 },
              newerTransferFee: { epoch: 0n, maximumFee: 5_000_000n, transferFeeBasisPoints: 150 },
            },
            ...(transferHook
              ? [{ __kind: "TransferHook" as const, authority: authority, programId: authority }]
              : []),
            {
              __kind: "TokenMetadata",
              updateAuthority: some(authority),
              mint: address(transferHook ? HOOK_MINT : RICH_MINT),
              name: "Hilo ‮Test",
              symbol: "HILO",
              uri: "",
              additionalMetadata: new Map(),
            },
          ]),
        }),
      );
    for (const [account, hook] of [
      [RICH_MINT, false],
      [HOOK_MINT, true],
    ] as const) {
      await cheat(surfpool.rpcUrl, "surfnet_setAccount", [
        account,
        { lamports: 10_000_000, owner: TOKEN_2022_PROGRAM_ADDRESS, data: hex(mint(hook)) },
      ]);
    }
    const rich = await clients.mintInfo("solana-fork", RICH_MINT);
    expect(rich.token).toMatchObject({ symbol: "HILO", decimals: 9, program: "token-2022" });
    expect(rich.name).toBe("Hilo Test");
    expect(rich.transferFee).toEqual({ basisPoints: 150, maximum: 5_000_000n });
    expect(rich.transferHook).toBe(false);
    expect((await clients.mintInfo("solana-fork", HOOK_MINT)).transferHook).toBe(true);
    const funded = await clients.fundTokenOnFork(ALICE, rich.token, 42n);
    expect(funded.raw).toBe(42n);
  });

  it("refuses an address that is not a mint", async () => {
    await expect(clients.tokenInfo("solana-fork", ALICE)).rejects.toThrow(
      /is not an SPL token mint on Solana fork/,
    );
  });

  it("reads rent from the chain", async () => {
    const rent = await clients.rentExemption("solana-fork", 165);
    expect(rent).toBeGreaterThan(0n);
  });
});
