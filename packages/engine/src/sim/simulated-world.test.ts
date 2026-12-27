import {
  chainRef,
  isBase58OfLength,
  nativeToken,
  parseAmount,
  type Amount,
  type SolanaAddress,
  type TokenRef,
  type WalletRef,
} from "@hilo/graph";
import { describe, expect, it } from "vitest";
import type { HostCapabilities, StepHandle } from "../capabilities";
import type { StepEvent } from "../events";
import { SIMULATED_ROUTER, SimulatedWorld } from "./simulated-world";

const CHAIN = chainRef("base-sepolia");
const ETH = nativeToken("base-sepolia");
const USDC: TokenRef = {
  chainId: CHAIN.chainId,
  address: "0x1000000000000000000000000000000000000001",
  symbol: "USDC",
  decimals: 6,
};
const TEST: TokenRef = {
  ...USDC,
  address: "0x2000000000000000000000000000000000000002",
  symbol: "TEST",
  decimals: 18,
};

function setup(options?: ConstructorParameters<typeof SimulatedWorld>[0]) {
  const world = new SimulatedWorld(options);
  world.addToken(USDC, "1");
  world.addToken(TEST, "0.5");
  const [main, savings] = world.wallets;
  if (main === undefined || savings === undefined) {
    throw new Error("Expected two wallets.");
  }
  world.setBalance(main.address, parseAmount("100", USDC));
  const events: StepEvent[] = [];
  const step = (stepKey: string, signal = new AbortController().signal): HostCapabilities => {
    const handle: StepHandle = {
      runId: "r",
      nodeId: "n",
      stepKey,
      mode: "simulation",
      signal,
      emit: (event) => {
        events.push(event);
      },
      beginIrreversible: () => undefined,
    };
    return world.forStep(handle);
  };
  const swap = (spend: Amount, receive: TokenRef, slippagePct = 1, key = "k") =>
    step(key).dex.swap({
      wallet: main,
      spend,
      receive,
      chain: CHAIN,
      slippagePct,
      deadlineSeconds: 60,
      confirmations: 1,
    });
  return { world, main, savings, events, step, swap };
}

describe("SimulatedWorld", () => {
  it("removes an empty wallet from this simulation only, and keeps the rest", async () => {
    const { world, main, step } = setup();
    const wallets = step("k").wallets;
    // Main holds coins; an empty wallet goes, once.
    expect(await wallets.remove(main)).toEqual({
      removed: false,
      reason: "Main still holds coins or tokens in this simulation, so it stays.",
    });
    const empty = await wallets.create("Empty", "evm");
    expect(await wallets.remove(empty)).toEqual({
      removed: true,
      reason: "Removed Empty in this simulation only.",
    });
    expect(await wallets.remove(empty)).toEqual({
      removed: true,
      reason: "Empty was already removed in this simulation.",
    });
    expect((await wallets.list()).map(({ label }) => label)).not.toContain("Empty");
    await expect(wallets.get(empty.id)).rejects.toThrow(
      "Empty was removed earlier in this simulation.",
    );
    await expect(wallets.get("nope")).rejects.toThrow('There is no wallet with the ID "nope".');
    expect(world.wallets.map(({ label }) => label)).toContain("Empty");

    // The last wallet of a family stays, even when empty.
    const solana = new SimulatedWorld({ wallets: ["Only EVM"] });
    const caps = solana.forStep({
      runId: "r",
      nodeId: "n",
      stepKey: "k",
      mode: "simulation",
      signal: new AbortController().signal,
      emit: () => undefined,
      beginIrreversible: () => undefined,
    }).wallets;
    const sol = await caps.create("Sol", "solana");
    expect(await caps.remove(sol)).toEqual({
      removed: false,
      reason: "Sol is the last Solana wallet, so it stays.",
    });
  });

  it("is deterministic", () => {
    expect(new SimulatedWorld().wallets).toEqual(new SimulatedWorld().wallets);
  });

  it("adopts outside wallets once, funded like its own", () => {
    const world = new SimulatedWorld();
    const outside = {
      id: "runner-1",
      label: "Real",
      address: "0x7000000000000000000000000000000000000007",
    } as const;
    world.adoptWallet(outside);
    world.adoptWallet(outside);
    expect(world.wallets.filter((wallet) => wallet.id === "runner-1")).toHaveLength(1);
    expect(world.balance(outside.address, ETH)).toEqual(parseAmount("1", ETH));
  });

  it("transfers funds, charges gas and moves the clock", async () => {
    const { world, main, savings, events, step } = setup();
    const before = world.clock.now();
    await step("k").chain.transfer({
      from: main,
      to: savings.address,
      amount: parseAmount("0.25", ETH),
      chain: CHAIN,
      confirmations: 2,
    });
    expect(world.balance(savings.address, ETH)).toEqual(parseAmount("1.25", ETH));
    expect(world.balance(main.address, ETH)).toEqual(parseAmount("0.749979", ETH));
    expect(world.clock.now() - before).toBe(4_000);
    expect(events.map((event) => event.type)).toEqual(["tx:submitted", "tx:confirmed"]);
  });

  it("rejects a transfer it cannot fund and leaves balances alone, gas included", async () => {
    const { world, main, savings, step } = setup();
    await expect(
      step("k").chain.transfer({
        from: main,
        to: savings.address,
        amount: parseAmount("1", ETH),
        chain: CHAIN,
        confirmations: 1,
      }),
    ).rejects.toMatchObject({ code: "insufficient-funds", message: /is needed/ });
    expect(world.balance(main.address, ETH)).toEqual(parseAmount("1", ETH));
    expect(world.txCount).toBe(0);
  });

  it("swaps with an exact approval that is fully used up", async () => {
    const { world, main, swap } = setup();
    const { received } = await swap(parseAmount("5", USDC), TEST);
    expect(received).toEqual(parseAmount("9.97", TEST));
    expect(world.balance(main.address, TEST)).toEqual(received);
    expect(world.balance(main.address, USDC)).toEqual(parseAmount("95", USDC));
    expect(world.allowance(main.address, SIMULATED_ROUTER, USDC).raw).toBe(0n);
    expect(world.txCount).toBe(2);
  });

  it("needs no approval to spend the native coin", async () => {
    const { world, swap } = setup();
    await swap(parseAmount("0.1", ETH), USDC);
    expect(world.txCount).toBe(1);
  });

  it("applies token taxes and enforces slippage", async () => {
    const { world, swap } = setup();
    world.setSafety(TEST, { buyTaxPct: 2 });
    await expect(swap(parseAmount("5", USDC), TEST, 1, "a")).rejects.toMatchObject({
      code: "slippage",
    });
    const { received } = await swap(parseAmount("5", USDC), TEST, 3, "b");
    expect(received).toEqual(parseAmount("9.7706", TEST));
  });

  it("cannot sell a honeypot, swap a token for itself, or cross networks", async () => {
    const { world, main, swap } = setup();
    world.setBalance(main.address, parseAmount("10", TEST));
    world.setSafety(TEST, { sellable: false });
    await expect(swap(parseAmount("1", TEST), USDC, 1, "a")).rejects.toThrow(/honeypot/);
    await expect(swap(parseAmount("1", USDC), USDC, 1, "b")).rejects.toThrow(/itself/);
    await expect(swap(parseAmount("1", nativeToken("sepolia")), USDC, 1, "c")).rejects.toThrow(
      /network/,
    );
  });

  it("returns the first result when a step repeats", async () => {
    const { world, swap, step } = setup();
    const first = await swap(parseAmount("5", USDC), TEST);
    world.addToken(TEST, "100");
    expect(await swap(parseAmount("5", USDC), TEST)).toEqual(first);
    expect(world.txCount).toBe(2);
    const wallet = await step("w").wallets.create("New", "evm");
    expect(await step("w").wallets.create("New", "evm")).toEqual(wallet);
    expect(world.wallets).toHaveLength(4);
  });

  it("approves, reports token info and prices", async () => {
    const { world, main, step } = setup();
    const caps = step("k");
    await caps.chain.approve({
      owner: main,
      spender: SIMULATED_ROUTER,
      amount: parseAmount("7", USDC),
      chain: CHAIN,
      confirmations: 0,
    });
    expect(world.allowance(main.address, SIMULATED_ROUTER, USDC)).toEqual(parseAmount("7", USDC));
    expect(await caps.chain.tokenInfo(CHAIN, USDC.address)).toEqual(USDC);
    expect(await caps.chain.tokenInfo(CHAIN, "native")).toEqual(ETH);
    expect(
      await caps.chain.tokenInfo(CHAIN, "0x3abc000000000000000000000000000000000003"),
    ).toMatchObject({ symbol: "SIM-3ABC", decimals: 18 });
    expect(await caps.dex.price(ETH, USDC)).toEqual({
      amount: parseAmount("2000", USDC),
      source: "simulation",
    });
    expect(await caps.wallets.balanceOf(main.address, TEST)).toEqual(parseAmount("0", TEST));
  });

  it("looks up wallets, checks tokens, confirms and notifies", async () => {
    const { world, main, step } = setup({ confirm: () => false });
    const caps = step("k");
    expect(await caps.wallets.list()).toHaveLength(3);
    expect(await caps.wallets.get(main.id)).toEqual(main);
    await expect(caps.wallets.get("nope")).rejects.toThrow(/no wallet/);
    expect(await caps.safety.checkToken(TEST)).toMatchObject({ sellable: true, riskScore: 10 });
    expect(await caps.confirm.request({ title: "?", details: {} })).toBe(false);
    await caps.notify.send("hello");
    expect(world.notifications).toEqual(["hello"]);
  });
});

describe("SimulatedWorld on Solana", () => {
  const SOL_CHAIN = chainRef("solana-devnet");
  const SOL = nativeToken("solana-devnet");
  const MINT: TokenRef = {
    family: "solana",
    chain: "solana-devnet",
    address: "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress,
    symbol: "TEST",
    decimals: 6,
    program: "token",
  };

  async function solanaSetup() {
    const { world, step, events } = setup();
    const a = await step("a").wallets.create("Main (Solana)", "solana");
    const b = await step("b").wallets.create("Second (Solana)", "solana");
    // Wallets created during a run start empty, as on EVM.
    expect(world.balance(a.address, SOL).raw).toBe(0n);
    world.setBalance(a.address, parseAmount("1", SOL));
    world.setBalance(b.address, parseAmount("1", SOL));
    return { world, step, events, a, b };
  }

  it("creates base58 wallets that hold SOL, not ETH", async () => {
    const { world, a } = await solanaSetup();
    expect(a.family).toBe("solana");
    expect(isBase58OfLength(a.address, 32)).toBe(true);
    const adopted: WalletRef = {
      family: "solana",
      id: "adopted",
      label: "Adopted",
      address: "11111111111111111111111111111112" as SolanaAddress,
    };
    world.adoptWallet(adopted);
    // Adopted wallets get 1 native coin on each network of their own family only.
    expect(world.balance(adopted.address, SOL)).toEqual(parseAmount("1", SOL));
    expect(world.balance(adopted.address, ETH).raw).toBe(0n);
  });

  it("moves SOL and names the transaction by a base58 signature", async () => {
    const { world, step, a, b } = await solanaSetup();
    const tx = await step("t").chain.transfer({
      from: a,
      to: b.address,
      amount: parseAmount("0.25", SOL),
      chain: SOL_CHAIN,
      confirmations: 1,
    });
    expect(tx.family).toBe("solana");
    expect(isBase58OfLength(tx.hash, 64)).toBe(true);
    expect(world.balance(b.address, SOL)).toEqual(parseAmount("1.25", SOL));
    // 0.25 sent, plus the base fee and the priority fee.
    expect(world.balance(a.address, SOL)).toEqual(parseAmount("0.749985", SOL));
  });

  it("charges the rent of the recipient's token account once, when it is created", async () => {
    const { world, step, a, b } = await solanaSetup();
    world.setBalance(a.address, parseAmount("10", MINT));
    const send = (key: string) =>
      step(key).chain.transfer({
        from: a,
        to: b.address,
        amount: parseAmount("1", MINT),
        chain: SOL_CHAIN,
        confirmations: 1,
      });
    await send("first");
    expect(world.balance(a.address, SOL)).toEqual(parseAmount("0.99794572", SOL));
    await send("second");
    expect(world.balance(a.address, SOL)).toEqual(parseAmount("0.99793072", SOL));
    expect(world.balance(b.address, MINT)).toEqual(parseAmount("2", MINT));
  });

  it("refuses approvals and wallets of the other family, with readable messages", async () => {
    const { world, step, a } = await solanaSetup();
    await expect(
      step("ap").chain.approve({
        owner: a,
        spender: "0x1000000000000000000000000000000000000001",
        amount: parseAmount("1", MINT),
        chain: SOL_CHAIN,
        confirmations: 1,
      }),
    ).rejects.toThrow(/Solana tokens have no approvals/);
    const [evmWallet] = world.wallets;
    if (evmWallet === undefined) {
      throw new Error("Expected a wallet.");
    }
    await expect(
      step("x").chain.transfer({
        from: evmWallet,
        to: a.address,
        amount: parseAmount("0.1", SOL),
        chain: SOL_CHAIN,
        confirmations: 1,
      }),
    ).rejects.toThrow(/Main is an EVM wallet, but the block uses solana-devnet/);
  });

  it("describes unknown SPL tokens with their program", async () => {
    const { step } = await solanaSetup();
    const token = await step("i").chain.tokenInfo(SOL_CHAIN, MINT.address);
    expect(token).toMatchObject({ family: "solana", chain: "solana-devnet", program: "token" });
    await expect(
      step("j").chain.tokenInfo(SOL_CHAIN, "0x1000000000000000000000000000000000000001"),
    ).rejects.toThrow(/is not a Solana token address/);
  });

  it("swaps SOL for a token without an approval", async () => {
    const { world, step, a } = await solanaSetup();
    world.addToken(MINT, "1");
    const result = await step("s").dex.swap({
      wallet: a,
      spend: parseAmount("0.1", SOL),
      receive: MINT,
      chain: SOL_CHAIN,
      slippagePct: 1,
      deadlineSeconds: 60,
      confirmations: 1,
    });
    // 0.1 SOL at 150 USD, minus the 0.3% pool fee.
    expect(result.received).toEqual(parseAmount("14.955", MINT));
    expect(world.txCount).toBe(1);
  });
});
