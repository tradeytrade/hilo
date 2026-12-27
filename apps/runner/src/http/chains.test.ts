import { USDC_MINT, evmForks } from "@hilo/chain";
import { STABLECOINS, type Amount, type EvmTokenRef } from "@hilo/graph";
import { afterEach, expect, it, vi } from "vitest";
import {
  TEST_MAINNET_PASSWORD,
  TEST_PASSWORD,
  startTestRunner,
  type TestRunner,
} from "../testing/runner";

let runner: TestRunner | undefined;

afterEach(async () => {
  await runner?.close();
});

it("lists the networks of both families, with explorer links where there is an explorer", async () => {
  runner = await startTestRunner();
  const { chains } = (await runner.call("GET", "/api/v1/chains")).json<{
    chains: { key: string; family: string; addressUrl: string | null; faucetUrl: string | null }[];
  }>();
  const url = (key: string) => chains.find((chain) => chain.key === key)?.addressUrl;
  expect(url("anvil-base-fork")).toBeNull();
  expect(url("base-sepolia")).toMatch(/^https:\/\/.+\/address\/\{address\}$/);
  expect(url("solana-devnet")).toBe("https://explorer.solana.com/address/{address}?cluster=devnet");
  expect(url("solana-fork")).toMatch(/\/address\/\{address\}\?cluster=custom&customUrl=http/);
  expect(chains.some((chain) => chain.key === "solana" || chain.key === "base")).toBe(false);
  // A testnet wallet starts empty, so each one says where to get coins; a fork needs no faucet.
  for (const { key, faucetUrl } of chains) {
    expect(faucetUrl === null).toBe(key.endsWith("-fork"));
  }
});

it("lists mainnets only when mainnet is on, and says what each still needs", async () => {
  runner = await startTestRunner({
    BASE_RPC_URL: "https://base.provider.example/v2/key",
  });
  await runner.turnOnMainnet();
  const answer = await runner.call("GET", "/api/v1/chains");
  const { chains } = answer.json<{
    chains: { key: string; network: string; needs: string | null; faucetUrl: string | null }[];
  }>();
  const mainnets = chains.filter(({ network }) => network === "mainnet");
  expect(mainnets).toHaveLength(7);
  expect(mainnets.find(({ key }) => key === "base")?.needs).toBeNull();
  expect(mainnets.find(({ key }) => key === "solana")?.needs).toMatch(/SOLANA_MAINNET_RPC_URL/);
  expect(chains.every(({ network, needs }) => network === "mainnet" || needs === null)).toBe(true);
  expect(answer.body).not.toContain("provider.example");
});

it("changes mainnet limits with the mainnet password only", async () => {
  runner = await startTestRunner();
  await runner.setUpVault();
  await runner.setUpMainnetVault();
  const body = { chain: "base", token: "native", perTx: "0.02", perDay: "0.1" };
  const put = (extra: object) => runner?.call("PUT", "/api/v1/limits", { ...body, ...extra });
  expect((await put({ password: TEST_PASSWORD }))?.statusCode).toBe(401);
  expect((await put({ password: TEST_MAINNET_PASSWORD, passwordAbove: "1" }))?.statusCode).toBe(
    400,
  );
  expect((await put({ password: TEST_MAINNET_PASSWORD }))?.statusCode).toBe(200);
  const { limits } = (await runner.call("GET", "/api/v1/limits?chain=base")).json<{
    limits: object[];
  }>();
  expect(limits).toMatchObject([{ perTx: "0.02", perDay: "0.1", passwordAbove: "0.004" }]);
});

it("chooses mainnet's limits as a whole, with the mainnet password only", async () => {
  runner = await startTestRunner();
  await runner.setUpVault();
  await runner.setUpMainnetVault("normal");
  const put = (body: object, path = "") => runner?.call("PUT", `/api/v1/limits${path}`, body);
  const get = async (chain = "base") =>
    (await runner?.call("GET", `/api/v1/limits?chain=${chain}`))?.json<object>();
  const normal = { perTx: "0.1", perDay: "0.5", passwordAbove: "0.1", isDefault: true };
  expect(await get()).toMatchObject({ limits: [normal] });
  expect(await get("solana")).toMatchObject({ limits: [{ perTx: "2.5", perDay: "12.5" }] });
  const own = { token: "native", perTx: "1", perDay: "2" };
  await put({ chain: "base", ...own, password: TEST_MAINNET_PASSWORD });
  await put({ chain: "base-sepolia", ...own, password: TEST_PASSWORD });

  const none = { preset: "none" };
  expect((await put({ ...none, password: TEST_PASSWORD }, "/preset"))?.statusCode).toBe(401);
  expect(runner.ctx.limits.preset).toBe("normal");
  expect((await put({ ...none, password: TEST_MAINNET_PASSWORD }, "/preset"))?.statusCode).toBe(
    200,
  );
  // The limit set for one coin went with it. The testnet's stays.
  expect(await get()).toEqual({ limits: [] });
  expect((await runner.call("GET", "/api/v1/session")).json()).toMatchObject({
    mainnetLimits: "none",
  });
  expect(await get("base-sepolia")).toMatchObject({ limits: [{ perTx: "1" }] });
});

it("says which forks run: none here", async () => {
  // A port nothing listens on, so a fork running on this computer does not count.
  const none = "http://127.0.0.1:1";
  runner = await startTestRunner({
    ...Object.fromEntries(evmForks().map(({ envVar }) => [envVar, none])),
    HILO_SOLANA_FORK_RPC_URL: none,
  });
  expect((await runner.call("GET", "/api/v1/chains/running")).json()).toEqual({ running: [] });
});

it("the Solana template buys the USDC mint recorded in packages/chain", () => {
  expect(STABLECOINS["solana-fork"]?.address).toBe(USDC_MINT);
});

it("shows an EVM wallet's stablecoin when it holds some, and its native coin always", async () => {
  runner = await startTestRunner();
  await runner.setUpVault();
  for (const label of ["Main", "Savings"]) {
    await runner.call("POST", "/api/v1/wallets", { label });
  }
  const { wallets } = (await runner.call("GET", "/api/v1/wallets")).json<{
    wallets: { id: string; label: string; address: string }[];
  }>();
  const main = wallets.find((wallet) => wallet.label === "Main");
  // Main holds 12.5 USDC, Savings none.
  vi.spyOn(runner.ctx.chains, "balanceOf").mockImplementation((owner, token: EvmTokenRef) => {
    const raw =
      token.address === "native" ? 10n ** 18n : owner === main?.address ? 12_500_000n : 0n;
    return Promise.resolve({ raw, decimals: token.decimals, token } satisfies Amount);
  });
  const read = async () =>
    (await runner?.call("GET", "/api/v1/wallets/balances?chain=anvil-base-fork"))?.json<{
      balances: {
        walletId: string;
        balance: { raw: string };
        tokens: { raw: string; token: { symbol: string } }[];
      }[];
    }>().balances;
  const balances = (await read()) ?? [];
  const tokensOf = (id: string | undefined) =>
    balances.find((entry) => entry.walletId === id)?.tokens.map((t) => [t.raw, t.token.symbol]);
  expect(tokensOf(main?.id)).toEqual([["12500000", "USDC"]]);
  expect(tokensOf(wallets.find((wallet) => wallet.label === "Savings")?.id)).toEqual([]);
  expect(balances.every((entry) => entry.balance.raw === String(10n ** 18n))).toBe(true);
});
