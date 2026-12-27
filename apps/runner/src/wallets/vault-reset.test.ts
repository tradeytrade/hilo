import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GraphSchema, parseAmount, type Graph } from "@hilo/graph";
import { parseEther, type Address, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getSetting, setSetting } from "../db/settings";
import { runs, spendLedger, steps } from "../db/schema";
import { VAULT_FILE, VAULT_FILES } from "../keystore/keystore";
import { ETH, literal, walletLiteral, type ScriptWallet } from "../testing/onchain-harness";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import { TxStore, type NewTx } from "../tx/tx-store";
import type { BalanceReads } from "./wallet-check";
import { RESET_PHRASE, VaultReset, type ResetBalance, type ResetPreview } from "./vault-reset";

/** Every network empty, except the balances a test sets. */
class FakeReads implements BalanceReads {
  readonly native = new Map<string, bigint>();
  evmNative(chain: string, owner: Address): Promise<bigint> {
    return Promise.resolve(this.native.get(`${chain}:${owner}`) ?? 0n);
  }
  evmToken(): Promise<bigint> {
    return Promise.resolve(0n);
  }
  evmDecimals(): Promise<number> {
    return Promise.resolve(6);
  }
  solanaNative(): Promise<bigint> {
    return Promise.resolve(0n);
  }
  solanaTokenAccounts(): Promise<[]> {
    return Promise.resolve([]);
  }
}

function sweep(main: ScriptWallet, savings: ScriptWallet): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "scr_sweep",
    name: "Sweep",
    settings: { chainDefault: "anvil-base-fork" },
    nodes: [
      {
        id: "tick",
        type: "trigger.schedule",
        position: { x: 0, y: 0 },
        config: { cron: "0 9 * * 1", timezone: "UTC" },
      },
      {
        id: "send",
        type: "action.transfer",
        position: { x: 200, y: 0 },
        literals: {
          from: walletLiteral(main),
          to: walletLiteral(savings),
          amount: literal({ type: "amount", value: parseAmount("0.01", ETH) }),
        },
      },
    ],
    edges: [{ id: "e", from: { node: "tick", pin: "exec" }, to: { node: "send", pin: "exec" } }],
  });
}

let counter = 0;
function sent(wallet: ScriptWallet): NewTx {
  counter += 1;
  const hash: Hex = `0x${counter.toString(16).padStart(64, "0")}`;
  return {
    runId: "run_1",
    stepKey: "send",
    seq: 0,
    purpose: "transfer",
    chainKey: "anvil-base-fork",
    chainId: 31337,
    walletId: wallet.id,
    from: wallet.address,
    nonce: counter,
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
    spends: [{ token: "native", amount: parseEther("0.01") }],
  };
}

/** Limits belong to networks, not to wallets: a reset keeps them. */
const LIMITS = '{"31337:native":{"perTx":"1","perDay":"2"}}';

describe("resetting the development vault", () => {
  let runner: TestRunner;
  let reads: FakeReads;
  let store: TxStore;
  let main: ScriptWallet;
  let savings: ScriptWallet;
  let told: string[];

  const preview = async (): Promise<ResetPreview> =>
    (await runner.call("GET", "/api/v1/keystore/reset")).json<ResetPreview>();
  const reset = (password: string, confirm: string) =>
    runner.call("POST", "/api/v1/keystore/reset", { password, confirm });

  beforeEach(async () => {
    reads = new FakeReads();
    runner = await startTestRunner({}, { reads });
    await runner.setUpVault();
    store = new TxStore(runner.ctx.db);
    const wallet = async (label: string, family = "evm") =>
      (await runner.call("POST", "/api/v1/wallets", { label, family })).json<ScriptWallet>();
    main = await wallet("Main");
    savings = await wallet("Savings");
    await wallet("Main (Solana)", "solana");
    const spare = await wallet("Spare");
    runner.ctx.wallets.archive(spare.id);
    // A script with a schedule and its grant, a finished run with its transaction, and the
    // settings that belong to wallets and runs.
    await runner.call("PUT", "/api/v1/scripts/scr_sweep", sweep(main, savings));
    const scheduled = await runner.call("POST", "/api/v1/schedules", {
      scriptId: "scr_sweep",
      triggerId: "tick",
      grant: {
        walletId: main.id,
        budgets: [{ token: "native", perTx: "0.01", total: "0.05" }],
        recipients: [],
        ownWallets: true,
        swaps: false,
        hours: 24,
      },
      password: TEST_PASSWORD,
      graph: sweep(main, savings),
    });
    expect(scheduled.statusCode).toBe(200);
    runner.ctx.db
      .insert(runs)
      .values({
        id: "run_1",
        scriptId: "scr_sweep",
        scriptName: "Sweep",
        record: "{}",
        status: "succeeded",
        startedAt: 1,
        finishedAt: 2,
      })
      .run();
    store.setState(store.recordSigned(sent(main)).id, "confirmed");
    setSetting(runner.ctx.db, "run-wallet:run_1:make", main.id);
    setSetting(runner.ctx.db, "run-notified:run_1:tell", "sent");
    setSetting(runner.ctx.db, `dbc-config:solana-fork:${main.address}:85`, "Config111");
    setSetting(runner.ctx.db, "spending-limits", LIMITS);
    told = [];
    runner.ctx.hub.add({
      send: (data) => {
        const message = JSON.parse(data) as { type: string; status?: { state: string } };
        told.push(
          message.status === undefined ? message.type : `${message.type}:${message.status.state}`,
        );
      },
    });
  });

  afterEach(async () => {
    await runner.close();
  });

  it("says what goes and what stays, before anything is removed", async () => {
    const before = await preview();
    expect(before).toMatchObject({
      vault: true,
      schedules: 1,
      runs: 1,
      transactions: 1,
      spends: 1,
      scriptsKept: 1,
      blockers: [],
    });
    expect(before.wallets.map(({ label, family, archived }) => [label, family, archived])).toEqual(
      expect.arrayContaining([
        ["Main", "evm", false],
        ["Savings", "evm", false],
        ["Main (Solana)", "solana", false],
        ["Spare", "evm", true],
      ]),
    );
    expect(before.wallets).toHaveLength(4);
  });

  it("shows what every wallet holds on testnets, removed ones too", async () => {
    reads.native.set(`base-sepolia:${main.address}`, parseEther("0.25"));
    const { balances } = (await runner.call("GET", "/api/v1/keystore/reset/balances")).json<{
      balances: ResetBalance[];
    }>();
    expect(balances).toHaveLength(4);
    const held = balances.flatMap(({ walletId, check }) =>
      check.networks
        .filter(({ state }) => state === "holds")
        .map(({ chain, holdings }) => [walletId, chain, holdings]),
    );
    expect(held).toEqual([[main.id, "base-sepolia", ["0.25 ETH"]]]);
  });

  it("needs the typed phrase and the vault password, and removes nothing without them", async () => {
    const wrongPhrase = await reset(TEST_PASSWORD, "reset");
    expect(wrongPhrase.statusCode).toBe(400);
    expect(wrongPhrase.json()).toEqual({ error: `Type "${RESET_PHRASE}" to confirm.` });
    const wrongPassword = await reset("not the password at all", RESET_PHRASE);
    expect(wrongPassword.statusCode).toBe(401);
    expect(await preview()).toMatchObject({ vault: true, schedules: 1, runs: 1 });
    expect(existsSync(join(runner.dir, VAULT_FILE))).toBe(true);
    expect(runner.ctx.wallets.everyWallet("development")).toHaveLength(4);
  });

  it("removes the vault, its wallets, schedules, grants and history; scripts stay", async () => {
    const [schedule] = runner.ctx.scheduler.list();
    expect(runner.ctx.grants.get(schedule?.grantId ?? "")).toBeDefined();

    const answer = await reset(TEST_PASSWORD, ` Reset Development Vault `);
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toMatchObject({ state: "none", backupVerified: false });

    expect(existsSync(join(runner.dir, VAULT_FILE))).toBe(false);
    expect(runner.ctx.wallets.everyWallet("development")).toEqual([]);
    expect(runner.ctx.scheduler.list()).toEqual([]);
    expect(runner.ctx.grants.list()).toEqual([]);
    expect((await runner.call("GET", "/api/v1/runs")).json()).toMatchObject({ runs: [] });
    expect(store.list()).toEqual([]);
    for (const key of [
      "run-wallet:run_1:make",
      "run-notified:run_1:tell",
      `dbc-config:solana-fork:${main.address}:85`,
    ]) {
      expect(getSetting(runner.ctx.db, key)).toBeUndefined();
    }
    expect(getSetting(runner.ctx.db, "backupVerified")).toBe("false");
    expect(getSetting(runner.ctx.db, "spending-limits")).toBe(LIMITS);
    expect(runner.ctx.scripts.list().map(({ id }) => id)).toEqual(["scr_sweep"]);
    expect(await preview()).toMatchObject({
      vault: false,
      wallets: [],
      schedules: 0,
      runs: 0,
      transactions: 0,
      spends: 0,
      scriptsKept: 1,
    });
    expect(told).toEqual(expect.arrayContaining(["vault-reset", "keystore:none", "wallets"]));
    // Editors hear "no vault", never "locked" on the way.
    expect(told).not.toContain("keystore:locked");

    // The "Create vault" flow starts again, with new words and new addresses.
    const created = (
      await runner.call("POST", "/api/v1/keystore/create", { password: TEST_PASSWORD })
    ).json<{ words: string[] }>();
    expect(created.words).toHaveLength(24);
  });

  it("leaves the mainnet vault, its wallets and its history exactly as they are", async () => {
    await runner.setUpMainnetVault();
    const real = (
      await runner.call("POST", "/api/v1/wallets", { label: "Real", vault: "mainnet" })
    ).json<ScriptWallet>();
    const { db } = runner.ctx;
    for (const [id, mode] of [
      // The names differ in one character that LIKE would take for a wildcard.
      ["run_2", "mainnet"],
      ["runx2", "fork"],
    ] as const) {
      db.insert(runs)
        .values({
          id,
          scriptId: "scr_sweep",
          scriptName: "Sweep",
          record: JSON.stringify({ mode }),
          status: "succeeded",
          startedAt: 1,
          finishedAt: 2,
        })
        .run();
      db.insert(steps).values({ runId: id, stepKey: "send", record: "{}" }).run();
      setSetting(db, `run-wallet:${id}:make`, real.id);
      setSetting(db, `run-notified:${id}:tell`, "sent");
    }
    // One settled and one still open: neither is the development vault's to wait for or delete.
    const onMainnet = (): NewTx => ({
      ...sent(real),
      runId: "run_2",
      chainKey: "base",
      chainId: 8453,
    });
    const settled = store.recordSigned(onMainnet()).id;
    store.setState(settled, "confirmed");
    const open = store.recordSigned(onMainnet()).id;
    setSetting(db, `dbc-config:solana:${real.address}:85`, "Config222");
    const vaultFile = readFileSync(join(runner.dir, VAULT_FILES.mainnet), "utf8");

    const before = await preview();
    expect(before).toMatchObject({ runs: 2, transactions: 1, spends: 1, blockers: [] });
    expect(before.wallets.map(({ label }) => label)).not.toContain("Real");
    expect((await reset(TEST_PASSWORD, RESET_PHRASE)).statusCode).toBe(200);

    expect(readFileSync(join(runner.dir, VAULT_FILES.mainnet), "utf8")).toBe(vaultFile);
    expect(runner.ctx.vaults.of("mainnet").status()).toMatchObject({ backupVerified: true });
    expect(runner.ctx.wallets.list().map(({ id }) => id)).toEqual([real.id]);
    expect(db.select({ id: runs.id }).from(runs).all()).toEqual([{ id: "run_2" }]);
    expect(db.select({ id: steps.runId }).from(steps).all()).toEqual([{ id: "run_2" }]);
    expect(
      store
        .list()
        .map(({ id }) => id)
        .sort(),
    ).toEqual([settled, open].sort());
    expect(db.select({ id: spendLedger.txId }).from(spendLedger).all()).toHaveLength(2);
    expect(getSetting(db, "run-wallet:run_2:make")).toBe(real.id);
    expect(getSetting(db, "run-notified:run_2:tell")).toBe("sent");
    expect(getSetting(db, `dbc-config:solana:${real.address}:85`)).toBe("Config222");
    for (const gone of ["run-wallet:runx2:make", "run-notified:runx2:tell", "schedules"]) {
      expect(getSetting(db, gone) ?? "[]").toBe("[]");
    }
  });

  it("does not happen while a transaction is not settled", async () => {
    store.recordSigned(sent(savings));
    const before = await preview();
    expect(before.blockers).toEqual([
      "1 transaction is not settled yet. Wait until it is, or speed up or cancel it in Run History.",
    ]);
    const refused = await reset(TEST_PASSWORD, RESET_PHRASE);
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toEqual({ error: before.blockers[0] });
    expect(runner.ctx.wallets.everyWallet("development")).toHaveLength(4);
    expect(existsSync(join(runner.dir, VAULT_FILE))).toBe(true);
  });

  it("does not happen while a run is running", async () => {
    const busy = new VaultReset({
      db: runner.ctx.db,
      keystore: runner.ctx.keystore,
      wallets: runner.ctx.wallets,
      checker: { check: () => Promise.reject(new Error("not read")) },
      activeRuns: () => 2,
      unsettled: () => 0,
      schedules: { count: () => 0, removeAll: () => undefined },
      endGrants: () => undefined,
      onReset: () => undefined,
    });
    expect(busy.preview().blockers).toEqual(["2 runs are running. Stop them first."]);
    await expect(busy.reset(TEST_PASSWORD, RESET_PHRASE)).rejects.toThrow(
      "2 runs are running. Stop them first.",
    );
    expect(runner.ctx.wallets.everyWallet("development")).toHaveLength(4);
  });
});
