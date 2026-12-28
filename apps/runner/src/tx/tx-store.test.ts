import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEther, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type HiloDatabase } from "../db/database";
import { MIGRATIONS_DIR } from "../paths";
import { NATIVE_DEFAULT, SpendingLimits } from "./limits";
import { TxStore, type NewTx } from "./tx-store";

const WALLET = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";
const TOKEN = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const describeEth = (spend: { amount: bigint }): string => `${spend.amount.toString()} wei`;

let counter = 0;
function newTx(overrides: Partial<NewTx> = {}): NewTx {
  counter += 1;
  const hash: Hex = `0x${counter.toString(16).padStart(64, "0")}`;
  return {
    runId: "run-1",
    stepKey: "send",
    seq: 0,
    purpose: "transfer",
    chainKey: "anvil-base-fork",
    chainId: 31337,
    walletId: "w1",
    from: WALLET,
    nonce: 0,
    hash,
    raw: hash,
    fields: {
      to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
      value: "1",
      data: "0x",
      gas: "21000",
      maxFeePerGas: "3",
      maxPriorityFeePerGas: "1",
    },
    summary: { title: "Send", lines: [] },
    replaces: undefined,
    spends: [{ token: "native", amount: parseEther("0.5") }],
    ...overrides,
  };
}

describe("the transaction journal and the spending limits", () => {
  let dir: string;
  let db: HiloDatabase;
  let now: number;
  let store: TxStore;
  let limits: SpendingLimits;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "hilo-tx-"));
    db = openDatabase(dir, MIGRATIONS_DIR);
    now = 1_000_000;
    store = new TxStore(db, () => now);
    limits = new SpendingLimits(db, store, () => now);
  });

  afterEach(() => {
    db.$client.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const check = (amount: bigint, token = "native") =>
    limits.check(WALLET, 31337, [{ token, amount }], describeEth).stepUp;

  it("finds a step's transaction, and a family oldest first", () => {
    const original = store.recordSigned(newTx());
    now += 1;
    const faster = store.recordSigned(newTx({ replaces: original.id, spends: [] }));
    now += 1;
    const fastest = store.recordSigned(newTx({ replaces: faster.id, spends: [] }));
    expect(store.forStep("run-1", "send", 0)?.id).toBe(original.id);
    expect(store.forStep("run-1", "send", 1)).toBeUndefined();
    expect(store.family(original.id).map((tx) => tx.id)).toEqual([
      original.id,
      faster.id,
      fastest.id,
    ]);
    expect(store.originalOf(fastest.id).id).toBe(original.id);
  });

  it("does not count a refused nonce as used, and lets the same bytes take its place", () => {
    const first = store.recordSigned(newTx({ nonce: 4 }));
    expect(store.highestNonce(WALLET, 31337)).toBe(4);
    store.setState(first.id, "refused");
    expect(store.highestNonce(WALLET, 31337)).toBeUndefined();
    const again = store.recordSigned(newTx({ nonce: 4, hash: first.hash, raw: first.raw }));
    expect(store.get(first.id)).toBeUndefined();
    expect(store.require(again.id).state).toBe("signed");
    expect(() => store.recordSigned(newTx({ hash: first.hash, raw: first.raw }))).toThrow(
      /already signed and sent/,
    );
  });

  it("allows 1 ETH per transaction and 5 ETH per 24 hours by default", () => {
    expect(check(parseEther("1"))).toBeUndefined();
    expect(check(parseEther("1.01"))).toMatch(/above your limit per transaction/);
    for (let i = 0; i < 9; i += 1) {
      store.recordSigned(newTx({ nonce: i }));
    }
    // 4.5 ETH spent: 0.5 more fits, 0.6 does not.
    expect(check(parseEther("0.5"))).toBeUndefined();
    expect(check(parseEther("0.6"))).toMatch(/above your limit for 24 hours/);
    now += 24 * 60 * 60 * 1000 + 1;
    expect(check(parseEther("1"))).toBeUndefined();
  });

  it("scales the default to the network's coin: 1,000 POL, where ETH has 1", () => {
    const polygon = (amount: bigint) =>
      limits.check(WALLET, 80002, [{ token: "native", amount }], describeEth).stepUp;
    expect(polygon(parseEther("1000"))).toBeUndefined();
    expect(polygon(parseEther("1001"))).toMatch(/above your limit per transaction/);
    expect(limits.limitFor(80002, "native")?.perDay).toBe(parseEther("5000"));
    expect(limits.limitFor(97, "native")).toEqual(NATIVE_DEFAULT);
  });

  it("starts mainnet with small limits, and asks for the password above a smaller amount", () => {
    const check = (network: number | "solana", amount: bigint) =>
      limits.check(WALLET, network, [{ token: "native", amount }], describeEth).stepUp;
    for (const network of [1, 8453, 42161, 10]) {
      expect(check(network, parseEther("0.002"))).toBeUndefined();
      expect(check(network, parseEther("0.0021"))).toMatch(/without your password/);
      expect(check(network, parseEther("0.011"))).toMatch(/limit per transaction/);
    }
    expect(limits.limitFor(137, "native")).toEqual({
      passwordAbove: parseEther("50"),
      perTx: parseEther("250"),
      perDay: parseEther("1250"),
    });
    expect(limits.limitFor(56, "native")).toEqual({
      passwordAbove: parseEther("0.006"),
      perTx: parseEther("0.03"),
      perDay: parseEther("0.15"),
    });
    expect(check("solana", 50_000_000n)).toBeUndefined();
    expect(check("solana", 50_000_001n)).toMatch(/without your password/);
    expect(check("solana", 250_000_001n)).toMatch(/limit per transaction/);
  });

  it("Normal takes a click up to ten times Careful's limits", () => {
    const check = (amount: bigint) =>
      limits.check(WALLET, 8453, [{ token: "native", amount }], describeEth).stepUp;
    limits.choose("normal");
    expect(check(parseEther("0.1"))).toBeUndefined();
    expect(check(parseEther("0.11"))).toMatch(/limit per transaction/);
    expect(limits.limitFor("solana", "native")).toEqual({
      passwordAbove: 2_500_000_000n,
      perTx: 2_500_000_000n,
      perDay: 12_500_000_000n,
    });
  });

  it("No limits never asks for the password on mainnet, and changes nothing elsewhere", () => {
    const check = (network: number | "solana", amount: bigint, token = "native") =>
      limits.check(WALLET, network, [{ token, amount }], describeEth, {
        fee: { amount: parseEther("9"), text: "9 ETH" },
      }).stepUp;
    limits.set(8453, "native", { perTx: 1n, perDay: 1n });
    limits.set(31337, TOKEN, { perTx: 10n, perDay: 15n });
    limits.choose("none");
    expect(check(8453, parseEther("1000"))).toBeUndefined();
    expect(check(1, 5n, TOKEN)).toBeUndefined();
    expect(check("solana", 10n ** 15n)).toBeUndefined();
    expect(check(31337, 11n, TOKEN)).toMatch(/per transaction/);
    expect(check(84532, 5n, TOKEN)).toMatch(/no spending limit set/);
    // A limit set afterwards still counts.
    limits.set(8453, TOKEN, { perTx: 10n, perDay: 15n });
    expect(check(8453, 11n, TOKEN)).toMatch(/per transaction/);
  });

  it("gives a mainnet limit a password threshold of a fifth, unless it names one", () => {
    limits.set(8453, TOKEN, { perTx: 100n, perDay: 500n });
    expect(limits.limitFor(8453, TOKEN)?.passwordAbove).toBe(20n);
    limits.set(8453, TOKEN, { perTx: 100n, perDay: 500n, passwordAbove: 0n });
    expect(limits.limitFor(8453, TOKEN)?.passwordAbove).toBe(0n);
    expect(() => {
      limits.set(8453, TOKEN, { perTx: 100n, perDay: 500n, passwordAbove: 101n });
    }).toThrow(/needs the password cannot be above/);
    limits.set("solana", "native", { perTx: 5n, perDay: 9n });
    expect(limits.limitFor("solana", "native")).toEqual({
      perTx: 5n,
      perDay: 9n,
      passwordAbove: 1n,
    });
    // Development limits have none: there, a click is enough within them.
    limits.set(31337, TOKEN, { perTx: 100n, perDay: 500n });
    expect(limits.limitFor(31337, TOKEN)).toEqual({ perTx: 100n, perDay: 500n });
  });

  it("asks for the password for a token without a limit, until one is set", () => {
    expect(check(5n, TOKEN)).toMatch(/no spending limit set/);
    limits.set(31337, TOKEN, { perTx: 10n, perDay: 15n });
    expect(check(10n, TOKEN)).toBeUndefined();
    expect(check(11n, TOKEN)).toMatch(/per transaction/);
    expect(() => {
      limits.set(31337, TOKEN, { perTx: 20n, perDay: 10n });
    }).toThrow(/cannot be above the limit per day/);
  });

  it("reports what was spent in 24 hours, and removes a set limit", () => {
    store.recordSigned(newTx({ nonce: 0 }));
    expect(limits.spentToday(WALLET, 31337, "native")).toBe(parseEther("0.5"));
    now += 24 * 60 * 60 * 1000 + 1;
    expect(limits.spentToday(WALLET, 31337, "native")).toBe(0n);

    limits.set(31337, TOKEN, { perTx: 10n, perDay: 15n });
    limits.set(31337, "native", { perTx: 1n, perDay: 2n });
    expect(limits.remove(31337, TOKEN)).toBe(true);
    expect(limits.remove(31337, TOKEN)).toBe(false);
    expect(check(5n, TOKEN)).toMatch(/no spending limit set/);
    // The native coin goes back to its default, and other limits stay.
    expect(limits.limitFor(31337, "native")).toEqual({ perTx: 1n, perDay: 2n });
    expect(limits.remove(31337, "native")).toBe(true);
    expect(limits.limitFor(31337, "native")).toEqual(NATIVE_DEFAULT);
  });

  it("counts what left the wallet: not refused or cancelled transactions", () => {
    for (let i = 0; i < 9; i += 1) {
      store.recordSigned(newTx({ nonce: i }));
    }
    expect(check(parseEther("0.6"))).toBeDefined();
    const refused = store.recordSigned(newTx({ nonce: 9 }));
    store.setState(refused.id, "refused");
    const cancelled = store.recordSigned(newTx({ nonce: 10 }));
    store.dropSpends([cancelled.id]);
    expect(store.spentSince(WALLET, 31337, "native", 0)).toBe(parseEther("4.5"));
  });

  it("does not count a transaction twice when it is sped up", () => {
    for (let i = 0; i < 9; i += 1) {
      store.recordSigned(newTx({ nonce: i }));
    }
    const original = store.recordSigned(newTx({ nonce: 9 }));
    // 5 ETH spent, including the original: a Speed up of it re-checks without counting it again.
    expect(check(parseEther("0.5"))).toBeDefined();
    expect(
      limits.check(WALLET, 31337, store.spendsOf(original.id), describeEth, {
        replacing: original.id,
      }).stepUp,
    ).toBeUndefined();
  });
});
