import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  DBC_INSTRUCTIONS,
  DBC_PROGRAM_ADDRESS,
  PUMP_INSTRUCTIONS,
  PUMP_PROGRAM_ADDRESS,
} from "@hilo/chain";
import { encodeBase58, decodeBase58, type SolanaAddress } from "@hilo/graph";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  AccountRole,
  address,
  createNoopSigner,
  getTransactionDecoder,
  type Instruction,
} from "@solana/kit";
import {
  SYSTEM_PROGRAM_ADDRESS,
  getCreateAccountInstruction,
  getTransferSolInstruction,
} from "@solana-program/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSolanaChain } from "../testing/fake-solana-chain";
import { TEST_PASSWORD, startTestRunner, type TestRunner } from "../testing/runner";
import type { ConfirmationMessage, ConfirmationView } from "./confirmations";
import type { Origin } from "./pipeline";
import type { SolanaWalletOfIntent } from "./solana-pipeline";
import { inspectMessage } from "./solana-message";

const RENT = 2_000_000n;
const ORIGIN = { runId: "run", stepKey: "step", seq: 0, confirmations: 1 };

/**
 * The key of an account being created (ADR-0023 §3): fresh, in memory only, used once, wiped, and
 * never needed again after a crash, because the journal holds the signed bytes.
 */
describe("signing for a new account", () => {
  let runner: TestRunner;
  let chain: FakeSolanaChain;
  let wallet: SolanaWalletOfIntent;
  let asked: ConfirmationView[];
  let approve: boolean;
  let onAsk: () => void;
  /** The very arrays the keystore holds, and copies taken when they were made. */
  let held: Uint8Array[];
  let copies: Uint8Array[];

  const keystoreOptions = {
    accountKey: () => {
      const key = ed25519.utils.randomSecretKey();
      held.push(key);
      copies.push(Uint8Array.from(key));
      return key;
    },
  };

  async function start(dir?: string): Promise<void> {
    chain = new FakeSolanaChain();
    runner = await startTestRunner({}, { solanaChain: chain, pollMs: 5 }, dir, keystoreOptions);
    runner.ctx.hub.add({
      send: (data) => {
        const message = JSON.parse(data) as ConfirmationMessage | { type: string };
        if (message.type !== "confirm") {
          return;
        }
        const { request } = message as Extract<ConfirmationMessage, { type: "confirm" }>;
        asked.push(request);
        onAsk();
        void runner.ctx.broker
          .decide(request.id, { approve, digest: request.digest })
          .catch(() => undefined);
      },
    });
  }

  beforeEach(async () => {
    held = [];
    copies = [];
    asked = [];
    approve = true;
    onAsk = () => undefined;
    await start();
    await runner.setUpVault();
    const row = runner.ctx.wallets.create("Main", "solana");
    if (row.family !== "solana") {
      throw new Error("not a Solana wallet");
    }
    wallet = {
      id: row.id,
      index: row.index,
      address: row.address,
      label: row.label,
      vault: row.vault,
    };
  });

  afterEach(async () => {
    await runner.close();
  });

  const creates = (account: SolanaAddress): Instruction =>
    getCreateAccountInstruction({
      payer: createNoopSigner(address(wallet.address)),
      newAccount: createNoopSigner(address(account)),
      lamports: RENT,
      space: 82n,
      programAddress: SYSTEM_PROGRAM_ADDRESS,
    });

  async function create(
    origin: Origin = ORIGIN,
    instruction: (account: SolanaAddress) => Instruction = creates,
  ): Promise<string> {
    const { account } = await runner.ctx.solanaPipeline.sendCreating(
      { purpose: "create-token", chainKey: "solana-fork", wallet, to: SYSTEM_PROGRAM_ADDRESS },
      origin,
      (created) =>
        Promise.resolve({
          instructions: [instruction(created)],
          spends: [],
          rent: RENT,
          title: "Create",
          lines: [],
          describe: ({ amount }) => amount.toString(),
        }),
    );
    return account;
  }

  /** Every way a key could be written down. */
  function forms(key: Uint8Array): string[] {
    const bytes = Buffer.from(key);
    return [bytes.toString("hex"), bytes.toString("base64").slice(0, 42), encodeBase58(key)];
  }

  function written(): string {
    return readdirSync(runner.dir)
      .map((name) => readFileSync(join(runner.dir, name)).toString("latin1"))
      .join("\n");
  }

  it("signs with both keys, once, and wipes the new one", async () => {
    const account = await create();
    expect(held).toHaveLength(1);
    expect(held[0]?.every((byte) => byte === 0)).toBe(true);
    const wire = getTransactionDecoder().decode(Buffer.from(chain.sent[0] ?? "", "base64"));
    for (const owner of [wallet.address, account]) {
      const signature = wire.signatures[address(owner)] ?? new Uint8Array(64);
      const key = decodeBase58(owner) ?? new Uint8Array();
      expect(ed25519.verify(signature, Uint8Array.from(wire.messageBytes), key)).toBe(true);
    }
    expect(asked[0]?.lines).toContainEqual(["New address", account]);
  });

  it("never writes the key anywhere", async () => {
    const said: string[] = [];
    runner.ctx.hub.add({ send: (data) => said.push(data) });
    await create();
    runner.ctx.db.$client.pragma("wal_checkpoint(TRUNCATE)");
    const everything = written() + said.join("\n") + JSON.stringify(asked);
    expect(everything).toContain("New address");
    for (const form of forms(copies[0] ?? new Uint8Array(32))) {
      expect(everything).not.toContain(form);
    }
    // The raw bytes too: the database stores some values as blobs.
    expect(everything).not.toContain(Buffer.from(copies[0] ?? []).toString("latin1"));
  });

  it.each([
    ["you decline", () => (approve = false)],
    ["the simulation fails", () => (chain.simulations = [{ failure: "no" }])],
    [
      "the vault locks meanwhile",
      () =>
        (onAsk = () => {
          runner.ctx.keystore.lock();
        }),
    ],
  ])("wipes the key when %s", async (_, arrange) => {
    arrange();
    await expect(create()).rejects.toThrow();
    expect(held[0]?.every((byte) => byte === 0)).toBe(true);
    expect(chain.sent).toEqual([]);
  });

  describe("after a crash between signing and landing", () => {
    /** The runner dies as `stage` starts, or once the bytes were sent. Returns what it journaled. */
    async function crash(stage?: "journal" | "broadcast"): Promise<string> {
      chain.land = false;
      const stop = new AbortController();
      runner.ctx.solanaPipeline.observe((reached) => {
        if (reached === stage) {
          throw new Error("The runner died.");
        }
      });
      const outcome = expect(create({ ...ORIGIN, signal: stop.signal })).rejects.toThrow();
      if (stage === undefined) {
        await vi.waitFor(() => {
          expect(chain.sent).toHaveLength(1);
        });
        stop.abort();
      }
      await outcome;
      const raw = runner.ctx.pipeline.store.list()[0]?.raw ?? "";
      const { dir } = runner;
      await runner.close({ keep: true });
      await start(dir);
      return raw;
    }

    it("signed but not journaled: nothing was sent, so it asks again for a new address", async () => {
      expect(await crash("journal")).toBe("");
      await runner.ctx.keystore.unlock(TEST_PASSWORD);
      await create();
      expect(asked).toHaveLength(2);
      expect(asked[0]?.lines).not.toEqual(asked[1]?.lines);
      expect(runner.ctx.pipeline.store.list()).toHaveLength(1);
    });

    it("journaled but not sent: sends those bytes, with a locked vault and no key", async () => {
      const raw = await crash("broadcast");
      expect(raw).not.toBe("");
      await create();
      expect(chain.sent).toEqual([raw]);
      expect(held).toHaveLength(1);
      expect(asked).toHaveLength(1);
    });

    it("never creates twice when the RPC forgot that it landed", async () => {
      await crash();
      const { store } = runner.ctx.pipeline;
      chain.land = false;
      chain.height += 151n;
      chain.accounts.add(store.list()[0]?.summary.meta?.newAccount ?? "");
      await expect(create()).rejects.toThrow(/landed.*not sent again/);
      expect(store.list().map(({ state }) => state)).toEqual(["confirmed"]);

      // From now on the journal alone is enough.
      chain.accounts.clear();
      await expect(create()).rejects.toThrow(/landed.*not sent again/);
      expect(asked).toHaveLength(1);
    });

    it("sends the same bytes again, with a locked vault and no key", async () => {
      const raw = await crash();
      expect(runner.ctx.keystore.status().state).toBe("locked");
      const account = await create();
      expect(chain.sent).toEqual([raw]);
      expect(held).toHaveLength(1);
      expect(asked).toHaveLength(1);
      expect(inspectMessage(decodeMessage(raw)).signers).toEqual([wallet.address, account]);
    });

    it("makes a new address, and asks again, only once the first can never land", async () => {
      const raw = await crash();
      chain.land = false;
      const [first] = runner.ctx.pipeline.store.list();
      chain.height += 151n;
      await runner.ctx.keystore.unlock(TEST_PASSWORD);
      const resumed = create();
      await vi.waitFor(() => {
        expect(chain.sent.at(-1)).not.toBe(raw);
        expect(chain.sent.length).toBeGreaterThan(0);
      });
      const second = runner.ctx.pipeline.store.list().find((row) => row.id !== first?.id);
      expect(asked).toHaveLength(2);
      expect(held).toHaveLength(2);
      expect(second?.summary.meta?.newAccount).not.toBe(first?.summary.meta?.newAccount);
      expect(runner.ctx.pipeline.store.require(first?.id ?? "").state).toBe("expired");
      chain.land = true;
      expect(await resumed).toBe(second?.summary.meta?.newAccount);
    });
  });

  describe("the keystore refuses", () => {
    const transfer = (account: SolanaAddress): Instruction =>
      getTransferSolInstruction({
        source: createNoopSigner(address(account)),
        destination: address(wallet.address),
        amount: 1n,
      });

    it("a new account that signs something other than its creation", async () => {
      await expect(create(ORIGIN, transfer)).rejects.toThrow(
        /only the transaction that creates it/,
      );
      expect(chain.sent).toEqual([]);
    });

    it("another instruction of a launchpad, signed by the same two accounts", async () => {
      let data: readonly number[] = PUMP_INSTRUCTIONS.createV2;
      const launch = (account: SolanaAddress): Instruction => ({
        programAddress: PUMP_PROGRAM_ADDRESS,
        accounts: [
          { address: address(account), role: AccountRole.WRITABLE_SIGNER },
          { address: address(wallet.address), role: AccountRole.WRITABLE_SIGNER },
        ],
        data: Uint8Array.from(data),
      });
      await create(ORIGIN, launch);
      expect(chain.sent).toHaveLength(1);

      for (const other of [PUMP_INSTRUCTIONS.sellV3, data.with(7, 0), data.slice(0, 7)]) {
        data = other;
        await expect(create({ ...ORIGIN, stepKey: String(other) }, launch)).rejects.toThrow(
          /only the transaction that creates it/,
        );
      }
      expect(chain.sent).toHaveLength(1);
    });

    it.each([
      ["a configuration", DBC_INSTRUCTIONS.createConfig, 0],
      ["a token", DBC_INSTRUCTIONS.createPool, 3],
      ["a liquidity position", DBC_INSTRUCTIONS.graduate, 5],
    ])("on Meteora, %s anywhere but in its place", async (_what, data, place) => {
      const signing =
        (start: readonly number[], at: number) =>
        (account: SolanaAddress): Instruction => ({
          programAddress: DBC_PROGRAM_ADDRESS,
          accounts: Array.from({ length: 8 }, (_, i) =>
            i === at
              ? { address: address(account), role: AccountRole.WRITABLE_SIGNER }
              : { address: address(wallet.address), role: AccountRole.WRITABLE_SIGNER },
          ),
          data: Uint8Array.from(start),
        });
      await create(ORIGIN, signing(data, place));
      for (const [start, at] of [
        [data, place + 1],
        [DBC_INSTRUCTIONS.swap2, place],
      ] as const) {
        await expect(
          create({ ...ORIGIN, stepKey: `${String(start)}:${String(at)}` }, signing(start, at)),
        ).rejects.toThrow(/only the transaction that creates it/);
      }
      expect(chain.sent).toHaveLength(1);
    });

    it("an account it did not just generate, and a second use", async () => {
      const { keystore } = runner.ctx;
      const real = keystore.signSolanaTransaction.bind(keystore);
      const stranger = encodeBase58(ed25519.utils.randomSecretKey()) as SolanaAddress;
      vi.spyOn(keystore, "signSolanaTransaction").mockImplementation(
        (index, from, key, authorization, bytes, account) => {
          expect(() => real(index, from, key, authorization, bytes)).toThrow(/its wallet alone/);
          expect(() => real(index, from, key, authorization, bytes, stranger)).toThrow(
            /its wallet alone/,
          );
          const signed = real(index, from, key, authorization, bytes, account);
          expect(() => real(index, from, key, authorization, bytes, account)).toThrow(
            /key is gone/,
          );
          return signed;
        },
      );
      await create();
    });

    it("to make one while the vault is locked", () => {
      runner.ctx.keystore.lock();
      expect(() => runner.ctx.keystore.newAccount()).toThrow(/locked/);
    });
  });
});

function decodeMessage(raw: string): Uint8Array {
  return Uint8Array.from(getTransactionDecoder().decode(Buffer.from(raw, "base64")).messageBytes);
}
