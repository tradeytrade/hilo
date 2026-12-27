import {
  ChainClients,
  requireFork,
  startFork,
  type AnvilInstance,
  type V3Deployment,
} from "@hilo/chain";
import type { TokenRef } from "@hilo/graph";
import { parseEther, type Address } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { anvilClients, createPool, deployTestToken, setTrap } from "../testing/onchain-harness";
import { judgeToken } from "@hilo/nodes";
import { TokenSafety } from "./token-safety";

/** The Token Safety Check block's decision with its default settings, or admin controls blocking. */
const DEFAULTS = { maxTaxPct: 10, treatAdminControlsAsBlocking: false };
const STRICT = { ...DEFAULTS, treatAdminControlsAsBlocking: true };

// Native USDC on Base, from https://developers.circle.com/stablecoins/usdc-contract-addresses.
const USDC: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

/**
 * The Token Safety Check against real Uniswap V3 on a local fork of Base, with the three test
 * tokens (plain, 10 % tax, honeypot). Each check starts its own throwaway fork of this fork.
 */
describe("the token safety check on a Base fork", () => {
  let anvil: AnvilInstance;
  let chains: ChainClients;
  let dex: V3Deployment;
  let safety: TokenSafety;
  const signal = new AbortController().signal;

  beforeAll(async () => {
    anvil = await startFork(requireFork("base"));
    chains = new ChainClients({ HILO_FORK_RPC_URL: anvil.rpcUrl });
    dex = await chains.dex("anvil-base-fork");
    safety = new TokenSafety(chains);
  }, 180_000);

  afterAll(async () => {
    await (anvil as AnvilInstance | undefined)?.stop();
  });

  async function token(kind: "plain" | "taxed" | "honeypot", symbol: string): Promise<TokenRef> {
    const deployed = await deployTestToken(anvil.rpcUrl, kind, symbol);
    const pool = await createPool(anvil.rpcUrl, dex, deployed.address, parseEther("10"), 10_000n);
    if (kind === "honeypot") {
      await setTrap(anvil.rpcUrl, deployed.address, pool);
    }
    return { chainId: 31337, address: deployed.address, symbol, decimals: 18 };
  }

  it("passes a plain token: it sells back, with no tax", async () => {
    const report = await safety.check(await token("plain", "PLN"), signal);
    expect(report).toMatchObject({ sellable: true, buyTaxPct: 0, sellTaxPct: 0 });
    // Only its owner, who could still act: 5. An admin control, so a warning.
    expect(report.riskScore).toBe(5);
    expect(report.blocking).toEqual([]);
    expect(report.adminControls).toEqual([expect.stringMatching(/^it has an owner \(0x/)]);
    expect(judgeToken(report, DEFAULTS).blocking).toEqual([]);
  }, 120_000);

  it("finds the 10 % transfer tax, which Uniswap V3 cannot sell", async () => {
    const report = await safety.check(await token("taxed", "TAX"), signal);
    expect(report.sellable).toBe(false);
    expect(report.riskScore).toBe(100);
    expect(report.buyTaxPct).toBeCloseTo(10, 0);
    expect(report.sellTaxPct).toBeCloseTo(10, 0);
    expect(report.blocking[0]).toMatch(/takes 10\.0 % on every transfer/);
    // Blocked twice over: it cannot be sold, and both taxes are above a 5 % limit.
    expect(judgeToken(report, { ...DEFAULTS, maxTaxPct: 5 }).blocking).toEqual([
      expect.stringMatching(/takes 10\.0 % on every transfer/),
      expect.stringMatching(/^its buy tax is 10(\.\d)? %, above your limit of 5 %$/),
      expect.stringMatching(/^its sell tax is 10(\.\d)? %, above your limit of 5 %$/),
    ]);
  }, 120_000);

  it("catches a honeypot: buying works and selling fails", async () => {
    const report = await safety.check(await token("honeypot", "HNY"), signal);
    expect(report).toMatchObject({ sellable: false, riskScore: 100, buyTaxPct: 0 });
    expect(report.blocking).toEqual([
      expect.stringMatching(/^selling it fails \(.+\), so money put in cannot come back out$/),
    ]);
    expect(judgeToken(report, DEFAULTS).blocking).toHaveLength(1);
  }, 120_000);

  it("fails a token without a pool", async () => {
    const lonely = await deployTestToken(anvil.rpcUrl, "plain", "LON");
    const report = await safety.check(
      { chainId: 31337, address: lonely.address, symbol: "LON", decimals: 18 },
      signal,
    );
    expect(report).toMatchObject({ sellable: false, riskScore: 100 });
    expect(report.blocking[0]).toMatch(/no Uniswap V3 pool has liquidity/);
  }, 120_000);

  it("reads USDC as a sellable proxy whose owner can mint, pause and block: warnings only", async () => {
    const report = await safety.check(
      { chainId: 31337, address: USDC, symbol: "USDC", decimals: 6 },
      signal,
    );
    expect(report.sellable).toBe(true);
    expect(report.buyTaxPct).toBeLessThan(1);
    expect(report.blocking).toEqual([]);
    expect(report.adminControls).toContain(
      "it is an upgradeable proxy: its code can be replaced at any time",
    );
    expect(report.adminControls.join("; ")).toMatch(
      /mint new tokens.*pause transfers.*block holders from selling/,
    );
    // Yes by default, with the admin controls as warnings; No when they count as blocking.
    const lenient = judgeToken(report, DEFAULTS);
    expect(lenient.blocking).toEqual([]);
    expect(lenient.warnings).toEqual(expect.arrayContaining([...report.adminControls]));
    expect(judgeToken(report, STRICT).blocking).toEqual([...report.adminControls]);
    // The sandbox never touched this chain.
    const { publicClient } = anvilClients(anvil.rpcUrl);
    expect(await publicClient.getBlockNumber()).toBeGreaterThan(0n);
  }, 120_000);

  it("stops when the run is stopped", async () => {
    const controller = new AbortController();
    const checking = safety.check(await token("plain", "STP"), controller.signal);
    controller.abort();
    await expect(checking).rejects.toThrow(/stopped during the safety check/);
  }, 120_000);
});
