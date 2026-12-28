import { swapRouter02Abi } from "@hilo/chain";
import { encodeFunctionData, erc20Abi, parseEther, type Address, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeChain } from "../testing/fake-chain";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import type { WalletOfIntent, WriteIntent } from "../tx/pipeline";
import type { EvmGrantScope } from "./grants";

const FRIEND: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const STRANGER: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const ROUTER: Address = "0x2626664c2603336E57B271c5C0b26F421741e481";
const TOKEN: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

describe("schedule grants (ADR-0019)", () => {
  let runner: TestRunner;
  let chain: FakeChain;
  let wallet: WalletOfIntent;
  let asked: number;

  beforeEach(async () => {
    chain = new FakeChain();
    asked = 0;
    runner = await startTestRunner({}, { chain: () => chain, pollMs: 5 });
    await runner.setUpVault();
    const created = (await runner.call("POST", "/api/v1/wallets", { label: "Main" })).json<{
      id: string;
    }>();
    const row = runner.ctx.wallets.getEvm(created.id);
    wallet = {
      id: row.id,
      index: row.index,
      address: row.address,
      label: row.label,
      vault: row.vault,
    };
    runner.ctx.hub.add({
      send: (data) => {
        if ((JSON.parse(data) as { type: string }).type === "confirm") {
          asked += 1;
        }
      },
    });
  });

  afterEach(async () => {
    await runner.close();
  });

  function scope(overrides: Partial<EvmGrantScope> = {}): EvmGrantScope {
    return {
      family: "evm",
      scriptId: "scr",
      graphHash: "hash",
      walletId: wallet.id,
      walletIndex: wallet.index,
      address: wallet.address,
      chainKey: "anvil-base-fork",
      budgets: [
        {
          token: "native",
          symbol: "ETH",
          decimals: 18,
          perTx: parseEther("0.1"),
          total: parseEther("0.25"),
        },
      ],
      recipients: [FRIEND],
      router: ROUTER,
      ...overrides,
    };
  }

  function send(value: bigint, to: Address = FRIEND): WriteIntent {
    return {
      purpose: "transfer",
      chainKey: "anvil-base-fork",
      wallet,
      to,
      data: "0x",
      value,
      spends: [{ token: "native", amount: value }],
      title: "Send",
      lines: [],
      describe: (spend) => `${spend.amount.toString()} wei`,
    };
  }

  let step = 0;
  /** Each call is a new step of the same scheduled run. */
  const scheduled = () => ({
    runId: "run-1",
    stepKey: `s${String((step += 1))}`,
    seq: 0,
    confirmations: 1,
  });

  async function granted(overrides: Partial<EvmGrantScope> = {}): Promise<string> {
    const grant = await runner.ctx.grants.create(scope(overrides), 24, TEST_PASSWORD);
    runner.ctx.grants.bindRun("run-1", grant.id);
    return grant.id;
  }

  it("signs inside the grant without asking, also after the vault auto-locked", async () => {
    const id = await granted();
    runner.ctx.keystore.lock("inactivity");
    const { tx } = await runner.ctx.pipeline.send(send(parseEther("0.1")), scheduled());
    expect(tx.state).toBe("confirmed");
    expect(asked).toBe(0);
    // The value, and the most the network fee could have been (it counts toward the total).
    const spent = BigInt(runner.ctx.grants.list()[0]?.budgets[0]?.spent ?? "0");
    expect(spent).toBeGreaterThan(parseEther("0.1"));
    expect(spent).toBeLessThan(parseEther("0.101"));
    expect(runner.ctx.keystore.holdsGrant(id)).toBe(true);
    // The vault itself stays locked: nothing else can sign.
    expect(runner.ctx.keystore.status()).toMatchObject({ state: "locked" });
  });

  it("refuses what the grant does not cover, before signing", async () => {
    await granted();
    const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
    const refuses = (intent: WriteIntent, message: RegExp) =>
      expect(runner.ctx.pipeline.send(intent, scheduled())).rejects.toThrow(message);
    await refuses(send(parseEther("0.01"), STRANGER), /is not an allowed recipient/);
    await refuses(send(parseEther("0.11")), /more ETH than the grant allows per transaction/);
    await runner.ctx.pipeline.send(send(parseEther("0.1")), scheduled());
    await runner.ctx.pipeline.send(send(parseEther("0.1")), scheduled());
    await refuses(send(parseEther("0.1")), /ETH budget \(network fees included\) is used up/);
    // An ERC-20 without a global limit would need the password: refused before the grant.
    // With one, the grant still has no budget for it; and approvals go only to the router.
    const usdc = (data: `0x${string}`, purpose: "transfer" | "approve"): WriteIntent => ({
      ...send(0n),
      purpose,
      to: TOKEN,
      data,
      spends: [{ token: TOKEN.toLowerCase(), amount: 5n }],
    });
    const transferUsdc = usdc(
      encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [FRIEND, 5n] }),
      "transfer",
    );
    await refuses(transferUsdc, /no spending limit.*cannot ask for your vault password/s);
    runner.ctx.limits.set(31337, TOKEN.toLowerCase(), {
      perTx: 100n,
      perDay: 100n,
      symbol: "USDC",
      decimals: 6,
    });
    await refuses(transferUsdc, /no budget for 0x833589/);
    await refuses(
      usdc(
        encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [STRANGER, 5n] }),
        "approve",
      ),
      /only to the Uniswap V3 router/,
    );
    expect(sign).toHaveBeenCalledTimes(2);
    expect(asked).toBe(0);
  });

  it("checks the calldata against what the transaction declares (M6 review R6)", async () => {
    const id = await granted({
      budgets: [
        ...scope().budgets,
        { token: TOKEN.toLowerCase(), symbol: "USDC", decimals: 6, perTx: 100n, total: 100n },
      ],
    });
    const refusal = (intent: WriteIntent): string | undefined =>
      runner.ctx.grants.refusal(id, intent, intent.spends);

    // An ERC-20 transfer whose encoded amount is not the one counted.
    const transfer = (encoded: bigint): WriteIntent => ({
      ...send(0n),
      to: TOKEN,
      data: encodeFunctionData({
        abi: erc20Abi,
        functionName: "transfer",
        args: [FRIEND, encoded],
      }),
      spends: [{ token: TOKEN.toLowerCase(), amount: 5n }],
    });
    expect(refusal(transfer(5n))).toBeUndefined();
    expect(refusal(transfer(50n))).toMatch(/encoded amount differs/);

    const single = (recipient: Address, amountIn: bigint, tokenIn: Address = TOKEN): Hex =>
      encodeFunctionData({
        abi: swapRouter02Abi,
        functionName: "exactInputSingle",
        args: [
          {
            tokenIn,
            tokenOut: STRANGER,
            fee: 3000,
            recipient,
            amountIn,
            amountOutMinimum: 1n,
            sqrtPriceLimitX96: 0n,
          },
        ],
      });
    const unwrap = (to: Address): Hex =>
      encodeFunctionData({ abi: swapRouter02Abi, functionName: "unwrapWETH9", args: [1n, to] });
    const swap = (calls: Hex[], value = 0n, spent = 5n): WriteIntent => ({
      ...send(value),
      purpose: "swap",
      to: ROUTER,
      value,
      data: encodeFunctionData({
        abi: swapRouter02Abi,
        functionName: "multicall",
        args: [1_000n, calls],
      }),
      spends:
        value > 0n
          ? [{ token: "native", amount: value }]
          : [{ token: TOKEN.toLowerCase(), amount: spent }],
    });
    const ROUTER_ITSELF: Address = "0x0000000000000000000000000000000000000002";
    expect(refusal(swap([single(wallet.address, 5n)]))).toBeUndefined();
    expect(refusal(swap([single(ROUTER_ITSELF, 5n), unwrap(wallet.address)]))).toBeUndefined();
    expect(refusal(swap([single(wallet.address, 1000n, STRANGER)], 1000n))).toBeUndefined();
    expect(refusal(swap([single(STRANGER, 5n)]))).toMatch(/pays out to someone other/);
    expect(refusal(swap([single(ROUTER_ITSELF, 5n), unwrap(STRANGER)]))).toMatch(
      /pays out to someone other/,
    );
    expect(refusal(swap([single(wallet.address, 50n)]))).toMatch(/amount differs/);
    expect(refusal(swap([single(wallet.address, 5n, STRANGER)], 1000n))).toMatch(/amount differs/);
    expect(refusal(swap([single(wallet.address, 5n), single(wallet.address, 5n)]))).toMatch(
      /does not allow/,
    );
    expect(refusal({ ...swap([]), data: "0xdeadbeef" })).toMatch(/not a call the grant knows/);
  });

  it("never asks for the password: above the global limit is refused", async () => {
    await granted({
      budgets: [
        {
          token: "native",
          symbol: "ETH",
          decimals: 18,
          perTx: parseEther("5"),
          total: parseEther("5"),
        },
      ],
    });
    await expect(runner.ctx.pipeline.send(send(parseEther("2")), scheduled())).rejects.toThrow(
      /cannot ask for your vault password/,
    );
    expect(asked).toBe(0);
  });

  it("pauses with a manual lock and the kill switch, and ends when revoked or expired", async () => {
    const stopped: string[] = [];
    runner.ctx.grants.onStop((_grant, reason, how) => stopped.push(`${how}: ${reason}`));

    const locked = await granted();
    runner.ctx.keystore.lock();
    expect(runner.ctx.keystore.holdsGrant(locked)).toBe(false);
    await expect(runner.ctx.pipeline.send(send(1n), scheduled())).rejects.toThrow(
      /grant has ended/,
    );

    await runner.call("POST", "/api/v1/keystore/unlock", { password: TEST_PASSWORD });
    const killed = await granted();
    await runner.call("POST", "/api/v1/kill-switch");
    expect(runner.ctx.keystore.holdsGrant(killed)).toBe(false);
    await runner.call("POST", "/api/v1/kill-switch/reset", { password: TEST_PASSWORD });

    const revoked = await granted();
    runner.ctx.grants.end(revoked, "Revoked in the editor.");
    expect(runner.ctx.keystore.holdsGrant(revoked)).toBe(false);

    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const expiring = await granted();
      vi.setSystemTime(Date.now() + 24 * 3_600_000);
      expect(runner.ctx.grants.get(expiring)).toBeUndefined();
      expect(runner.ctx.keystore.holdsGrant(expiring)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
    expect(stopped).toEqual([
      "paused: The vault was locked by hand.",
      expect.stringMatching(/^paused: The kill switch is on/),
      "ended: Revoked in the editor.",
      "ended: The grant expired.",
    ]);
  });

  it("resumes several with one password, or none of them", async () => {
    const [a, b] = [await granted(), await granted()];
    runner.ctx.policies.pauseAll("Paused.");
    const resume = (ids: string[], password = TEST_PASSWORD) =>
      runner.ctx.grants.resume("development", ids, password);
    const held = () => [a, b].map((id) => runner.ctx.keystore.holdsGrant(id));
    await expect(resume([a, b], "wrong password!")).rejects.toThrow();
    await expect(resume([a, "gone"])).rejects.toThrow(/not paused any more/);
    await expect(runner.ctx.grants.resume("mainnet", [a], TEST_PASSWORD)).rejects.toThrow(
      /not paused any more/,
    );
    // Deleted while the password was being checked: nothing stays able to sign.
    const racing = resume([a, b]);
    runner.ctx.grants.end(b, "Deleted.");
    await expect(racing).rejects.toThrow(/not paused any more/);
    expect(held()).toEqual([false, false]);
    await resume([a]);
    expect(held()).toEqual([true, false]);
  });

  it("a lock by hand while the password is checked leaves no key behind", async () => {
    const creating = runner.ctx.grants.create(scope(), 24, TEST_PASSWORD);
    runner.ctx.keystore.lock();
    await expect(creating).rejects.toThrow(/locked meanwhile/);
    expect(runner.ctx.grants.list()).toEqual([]);
  });

  it("needs the vault password, and has limits on its own shape", async () => {
    await expect(runner.ctx.grants.create(scope(), 24, "wrong password!")).rejects.toThrow();
    await expect(runner.ctx.grants.create(scope(), 24 * 31, TEST_PASSWORD)).rejects.toThrow(
      /between 1 hour and 30 days/,
    );
    await expect(
      runner.ctx.grants.create(scope({ budgets: [] }), 24, TEST_PASSWORD),
    ).rejects.toThrow(/budget for at least one token/);
  });

  it("a granted authorization signs only with a key that is held for it", () => {
    const authorization = runner.ctx.broker.authorizeGranted("00".repeat(32), "not-a-grant");
    expect(() =>
      runner.ctx.keystore.signTransaction(wallet.index, wallet.address, authorization, {
        type: "eip1559",
        chainId: 31337,
        nonce: 0,
        to: FRIEND,
        value: 1n,
        gas: 21_000n,
        maxFeePerGas: 1n,
        maxPriorityFeePerGas: 1n,
      }),
    ).toThrow(/grant or rule has ended/);
  });

  it("runs that are not bound to a grant still ask", async () => {
    await granted();
    const sending = runner.ctx.pipeline.send(send(parseEther("0.1")), {
      runId: "another-run",
      stepKey: "s",
      seq: 0,
      confirmations: 1,
    });
    await vi.waitFor(() => {
      expect(asked).toBe(1);
    });
    const [pending] = runner.ctx.broker.list();
    await runner.ctx.broker.decide(pending?.id ?? "", {
      approve: false,
      digest: pending?.digest ?? "",
      password: undefined,
    });
    await expect(sending).rejects.toThrow(/Not approved/);
  });
});
