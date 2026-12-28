import { ChainError } from "@hilo/chain";
import { decodeBase58, type SolanaAddress } from "@hilo/graph";
import { ed25519 } from "@noble/curves/ed25519.js";
import { address, createNoopSigner, getTransactionDecoder } from "@solana/kit";
import {
  SYSTEM_PROGRAM_ADDRESS,
  getCreateAccountInstruction,
  getTransferSolInstruction,
} from "@solana-program/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSolanaChain } from "../testing/fake-solana-chain";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import type { ConfirmationMessage, ConfirmationView } from "./confirmations";
import { STAGES, type Stage } from "./pipeline";
import {
  priorityPrice,
  type SolanaWalletOfIntent,
  type SolanaWriteIntent,
} from "./solana-pipeline";
import { failureText, SolanaRefusedError, walletChanges } from "./solana-tx-chain";

/** Public sample addresses (the Solana cookbook's vector). */
const FRIEND = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
const MINT = "7QPgyQwNLqnoSwHEuK8wKy2Y3Ani6EHoZRihTuWkwxbc";
const SOL = 1_000_000_000n;

const utility = { runId: undefined, stepKey: undefined, seq: 0, confirmations: 1 };
const step = { runId: "run", stepKey: "step", seq: 0, confirmations: 1 };

describe("the Solana pipeline", () => {
  let runner: TestRunner;
  let chain: FakeSolanaChain;
  let stages: Stage[];
  let wallet: SolanaWalletOfIntent;
  let asked: ConfirmationView[];
  let answer: "approve" | "decline";
  let password: string | undefined;
  /** Runs when the dialog opens, before it is answered. */
  let onAsk: () => void;

  beforeEach(async () => {
    chain = new FakeSolanaChain();
    stages = [];
    asked = [];
    answer = "approve";
    password = undefined;
    onAsk = () => undefined;
    runner = await startTestRunner({}, { solanaChain: chain, pollMs: 5 });
    runner.ctx.solanaPipeline.observe((stage) => stages.push(stage));
    await runner.setUpVault();
    const row = runner.ctx.wallets.create("Main (Solana)", "solana");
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
          .decide(request.id, { approve: answer === "approve", digest: request.digest, password })
          .catch(() => undefined);
      },
    });
  });

  afterEach(async () => {
    await runner.close();
  });

  function transfer(lamports = SOL / 10n): SolanaWriteIntent {
    return {
      purpose: "transfer",
      chainKey: "solana-fork",
      wallet,
      to: FRIEND,
      instructions: [
        getTransferSolInstruction({
          source: createNoopSigner(address(wallet.address)),
          destination: address(FRIEND),
          amount: lamports,
        }),
      ],
      spends: [{ token: "native", amount: lamports }],
      title: "Send",
      lines: [["To", FRIEND]],
      describe: ({ token, amount }) => `${amount.toString()} of ${token}`,
    };
  }

  const send = (intent = transfer(), origin: typeof utility | typeof step = utility) =>
    runner.ctx.solanaPipeline.send(intent, origin);
  const rows = () => runner.ctx.pipeline.store.list();
  const spent = (): bigint => runner.ctx.limits.spentToday(wallet.address, "solana-fork", "native");

  it("runs every stage in order, and simulates the final bytes before signing", async () => {
    const { tx } = await send();
    expect(stages).toEqual([...STAGES]);
    expect(chain.calls).toEqual(["simulate", "simulate", "simulate-final", "broadcast"]);
    expect(tx).toMatchObject({ family: "solana", state: "confirmed", to: FRIEND });
    expect(spent()).toBe(SOL / 10n);
  });

  it("broadcasts a transaction signed by the wallet, with the signature as its ID", async () => {
    const { tx } = await send();
    const wire = getTransactionDecoder().decode(Buffer.from(chain.sent[0] ?? "", "base64"));
    const signature = decodeBase58(tx.hash) ?? new Uint8Array();
    const key = decodeBase58(wallet.address) ?? new Uint8Array();
    expect(ed25519.verify(signature, Uint8Array.from(wire.messageBytes), key)).toBe(true);
    expect(Buffer.from(wire.signatures[address(wallet.address)] ?? []).equals(signature)).toBe(
      true,
    );
  });

  it("shows what leaves and arrives, as simulated", async () => {
    chain.simulations = [
      {
        changes: {
          fee: 5_000n,
          sol: -SOL / 10n,
          tokens: new Map([[MINT, { raw: 42n, decimals: 6 }]]),
        },
      },
    ];
    await send();
    expect(asked[0]?.lines).toEqual([
      ["To", FRIEND],
      ["Leaves your wallet", "100000000 of native"],
      ["Arrives in your wallet", `42 of ${MINT}`],
      ["Network fee", "0.000005 SOL"],
      ["Simulation", "Succeeded"],
    ]);
  });

  it("sends nothing when declined or when the simulation fails", async () => {
    answer = "decline";
    await expect(send()).rejects.toThrow(/Not approved/);
    chain.simulations = [{ failure: "Transfer: insufficient lamports 1, need 2" }];
    await expect(send()).rejects.toMatchObject({
      stage: "simulate",
      code: "insufficient-funds",
    });
    expect(chain.sent).toEqual([]);
    expect(rows()).toEqual([]);
  });

  describe("refuses a transaction that takes more than declared", () => {
    const taking = (sol: bigint, token = 0n) => ({
      changes: {
        fee: 5_000n,
        sol: -sol,
        tokens: new Map(token === 0n ? [] : [[MINT, { raw: -token, decimals: 6 }]]),
      },
    });

    it("in SOL, or in a token nobody mentioned", async () => {
      chain.simulations = [taking(SOL / 10n + 1n)];
      await expect(send()).rejects.toThrow(/more than this step declared/);
      chain.simulations = [taking(0n, 1n)];
      await expect(send()).rejects.toThrow(new RegExp(`takes 1 of ${MINT}`));
      expect(asked).toEqual([]);
    });

    it("also when it only starts to while the dialog is open", async () => {
      chain.simulations = [taking(0n), taking(0n), taking(SOL)];
      await expect(send()).rejects.toThrow(/more than this step declared/);
      expect(asked).toHaveLength(1);
      expect(chain.sent).toEqual([]);
    });

    it("counts declared rent as SOL that may leave, and toward the limits", async () => {
      chain.simulations = [taking(SOL / 10n + 2_000_000n)];
      await send({ ...transfer(), rent: 2_000_000n });
      expect(spent()).toBe(SOL / 10n + 2_000_000n);
    });
  });

  it("refuses a swap that brings in less than its minimum", async () => {
    const gain = (raw: bigint) => ({
      changes: { fee: 5_000n, sol: 0n, tokens: new Map([[MINT, { raw, decimals: 6 }]]) },
    });
    const swap = { ...transfer(), receives: { token: MINT, amount: 10n } };
    chain.simulations = [gain(9n)];
    await expect(send(swap)).rejects.toThrow(/brings 9 of .* less than the minimum of 10 of/);
    expect(asked).toEqual([]);
    chain.simulations = [gain(10n)];
    expect((await send(swap)).tx.state).toBe("confirmed");
  });

  it("refuses a transaction too large for the network", async () => {
    const [one] = transfer().instructions;
    if (one === undefined) {
      throw new Error("no instruction");
    }
    const huge = { ...one, data: new Uint8Array(1_300) };
    await expect(send({ ...transfer(), instructions: [huge] })).rejects.toThrow(/too large/);
  });

  it("asks for the password above the limits, 1 SOL per transaction by default", async () => {
    password = TEST_PASSWORD;
    await send(transfer(2n * SOL));
    expect(asked[0]?.stepUp).toMatch(/above your limit per transaction/);
  });

  it("refuses another signer, its own compute budget, mainnet and the kill switch", async () => {
    const other = getTransferSolInstruction({
      source: createNoopSigner(address(FRIEND)),
      destination: address(wallet.address),
      amount: 1n,
    });
    await expect(send({ ...transfer(), instructions: [other] })).rejects.toThrow(
      /another wallet's signature/,
    );
    await expect(
      send({
        ...transfer(),
        instructions: [{ programAddress: address("ComputeBudget111111111111111111111111111111") }],
      }),
    ).rejects.toThrow(/compute budget/);
    await expect(send({ ...transfer(), chainKey: "solana" })).rejects.toThrow(
      /^Add SOLANA_MAINNET_RPC_URL to .env/,
    );
    onAsk = () => {
      runner.ctx.emergency.press("test");
    };
    await expect(send()).rejects.toMatchObject({ code: "killed" });
    expect(chain.sent).toEqual([]);
  });

  it("never signs a fork transaction with a real network's blockhash", async () => {
    chain.blockhash = "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn";
    await expect(send()).rejects.toThrow(/could be replayed on a real network/);
    expect(rows()).toEqual([]);
  });

  it("gives two equal transfers different signatures", async () => {
    const [a, b] = await Promise.all([send(), send()]);
    expect(a.tx.hash).not.toBe(b.tx.hash);
  });

  it("reports a transaction that landed but failed", async () => {
    chain.landedFailure = "out of luck";
    await expect(send()).rejects.toThrow(/landed but failed: out of luck/);
    expect(rows()[0]?.state).toBe("failed");
  });

  describe("until it lands or expires", () => {
    it("keeps sending the same bytes after no answer, and signs once", async () => {
      chain.failBroadcasts.push(new ChainError("The network did not answer."));
      const { tx } = await send();
      expect(chain.sent).toEqual([tx.raw]);
      expect(rows()).toHaveLength(1);
    });

    it("goes on waiting through a short RPC failure", async () => {
      let failures = 3;
      chain.statusOf = () => {
        if (failures > 0) {
          failures -= 1;
          throw new ChainError("RPC down.");
        }
        return { commitment: "confirmed", failure: undefined };
      };
      const { tx } = await send();
      expect(tx.state).toBe("confirmed");
      expect(failures).toBe(0);
      expect(rows()).toHaveLength(1);
    });

    it("treats a refused first send as never sent", async () => {
      chain.failBroadcasts.push(new SolanaRefusedError("The network refused the transaction."));
      await expect(send()).rejects.toMatchObject({ stage: "broadcast" });
      expect(rows()[0]?.state).toBe("refused");
      expect(spent()).toBe(0n);
    });

    it("gives up only once it can never land, and frees the limits", async () => {
      chain.land = false;
      const sending = send();
      const outcome = expect(sending).rejects.toThrow(/can never land now/);
      await vi.waitFor(() => {
        expect(chain.sent).toHaveLength(1);
      });
      chain.height += 150n; // Its last valid block: it could still be in this one.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(rows()[0]?.state).toBe("broadcast");
      chain.height += 1n;
      await outcome;
      expect(rows()[0]?.state).toBe("expired");
      expect(spent()).toBe(0n);
    });

    it("a resumed step finishes what it sent, and signs again only after it expired", async () => {
      chain.land = false;
      const stop = new AbortController();
      const crashed = runner.ctx.solanaPipeline.send(transfer(), { ...step, signal: stop.signal });
      const outcome = expect(crashed).rejects.toMatchObject({ code: "stopped" });
      await vi.waitFor(() => {
        expect(chain.sent).toHaveLength(1);
      });
      stop.abort();
      await outcome;
      const [first] = rows();

      // Resumed while it can still land: the same bytes, no new dialog.
      const resumed = send(transfer(), step);
      await vi.waitFor(
        () => {
          expect(chain.sent).toHaveLength(2);
        },
        { timeout: 4_000 },
      );
      expect(new Set(chain.sent)).toEqual(new Set([first?.raw]));
      expect(asked).toHaveLength(1);

      // It expires: the same step now asks and signs again.
      chain.height += 151n;
      chain.land = true;
      const { tx } = await resumed;
      expect(asked).toHaveLength(2);
      expect(tx.id).not.toBe(first?.id);
      expect(
        rows()
          .map((row) => row.state)
          .sort(),
      ).toEqual(["confirmed", "expired"]);
      expect(spent()).toBe(SOL / 10n);
      // Once more: nothing new is sent.
      const sends = chain.sent.length;
      expect((await send(transfer(), step)).tx.id).toBe(tx.id);
      expect(chain.sent).toHaveLength(sends);
    });

    it("Speed up sends the same bytes; Cancel stops, and it ends once expired", async () => {
      chain.land = false;
      const sending = send();
      const outcome = expect(sending).rejects.toMatchObject({ code: "cancelled" });
      await vi.waitFor(() => {
        expect(chain.sent).toHaveLength(1);
      });
      const id = rows()[0]?.id ?? "";
      expect(await runner.ctx.solanaPipeline.status(id)).toBe("pending");
      const faster = await runner.call("POST", `/api/v1/transactions/${id}/speed-up`);
      expect(faster.statusCode).toBe(202);
      expect(new Set(chain.sent).size).toBe(1);
      const cancel = await runner.call("POST", `/api/v1/transactions/${id}/cancel`);
      expect(cancel.statusCode).toBe(202);
      expect(await runner.ctx.solanaPipeline.status(id)).toBe("stopping");
      chain.height += 151n;
      await outcome;
      expect(rows()[0]?.state).toBe("cancelled");
      expect(spent()).toBe(0n);
      expect(rows()).toHaveLength(1);
    });
  });

  describe("the keystore", () => {
    it("signs only what was approved, once, whatever the pipeline hands it", async () => {
      const { keystore } = runner.ctx;
      const real = keystore.signSolanaTransaction.bind(keystore);
      const spy = vi.spyOn(keystore, "signSolanaTransaction");
      spy.mockImplementation((index, from, key, authorization, bytes) => {
        const forged: unknown = {};
        const changed = bytes.slice();
        // The last byte is the empty lookup-table list; before it, the transfer's amount.
        changed[changed.length - 4] = (changed[changed.length - 4] ?? 0) ^ 1;
        expect(() => real(index, from, key, authorization, changed)).toThrow(/differs from what/);
        // Another network: the fork's blockhash gives it away before the digest does.
        for (const other of ["solana-devnet", "solana"] as const) {
          expect(() => real(index, from, other, authorization, bytes)).toThrow(/Refusing to sign/);
        }
        expect(() => real(index + 1, from, key, forged as typeof authorization, bytes)).toThrow(
          /not issued by Hilo/,
        );
        expect(() => real(index, FRIEND, key, authorization, bytes)).toThrow(/its wallet alone/);
        const signed = real(index, from, key, authorization, bytes);
        expect(() => real(index, from, key, authorization, bytes)).toThrow(/already used/);
        return signed;
      });
      await send();
      expect(spy).toHaveBeenCalledOnce();
    });
  });

  describe("a bundle", () => {
    const TIP = 1_000_000n;
    let second: SolanaWalletOfIntent;

    beforeEach(() => {
      const row = runner.ctx.wallets.getSolana(runner.ctx.wallets.create("Second", "solana").id);
      second = {
        id: row.id,
        index: row.index,
        address: row.address,
        label: row.label,
        vault: row.vault,
      };
    });

    const part = (stepKey: string, phase: "collect" | "replay") => ({
      ...step,
      stepKey,
      bundle: { key: "bundle", phase },
    });
    const from = (owner: SolanaWalletOfIntent, lamports: bigint): SolanaWriteIntent => ({
      ...transfer(lamports),
      wallet: owner,
      title: `Send ${String(lamports)}`,
      instructions: [
        getTransferSolInstruction({
          source: createNoopSigner(address(owner.address)),
          destination: address(FRIEND),
          amount: lamports,
        }),
      ],
    });

    async function collect(): Promise<void> {
      const { solanaPipeline } = runner.ctx;
      solanaPipeline.openBundle("run", "bundle");
      await solanaPipeline.send(from(wallet, SOL / 10n), part("one", "collect"));
      await solanaPipeline.send(from(second, SOL / 5n), part("two", "collect"));
    }
    const sendBundle = (tries = 2, signal?: AbortSignal) =>
      runner.ctx.solanaPipeline.sendBundle(
        { key: "bundle", tip: TIP, tipAccount: FRIEND, tries },
        { ...step, stepKey: "bundle", signal },
      );
    const states = () => rows().map((row) => row.state);
    const sentBundles = (count: number) =>
      vi.waitFor(() => {
        expect(chain.bundles).toHaveLength(count);
      });

    it("asks once, sends everything together, and gives each block its own result", async () => {
      await collect();
      expect(rows()).toEqual([]); // collecting signs nothing
      expect(await sendBundle()).toEqual({ landed: true, count: 2 });
      expect(asked).toHaveLength(1);
      expect(asked[0]?.title).toBe("Send a bundle of 2 transactions");
      const lines = new Map(asked[0]?.lines);
      expect(lines.get("1. Main (Solana)")).toContain("Send 100000000 · To: ");
      expect(lines.get("2. Second")).toContain("Send 200000000 · To: ");
      expect(lines.get("Tip")).toMatch(/^0.001 SOL/);
      expect(chain.bundles).toHaveLength(1);
      expect(chain.bundles[0]).toHaveLength(2);
      expect(chain.sent).toEqual([]); // never one by one
      expect(states()).toEqual(["confirmed", "confirmed"]);
      expect(spent()).toBe(SOL / 10n);
      const { limits } = runner.ctx;
      expect(limits.spentToday(second.address, "solana-fork", "native")).toBe(SOL / 5n + TIP);

      // The second pass reads the results back: no dialog, nothing sent.
      const one = await send(from(wallet, SOL / 10n), part("one", "replay"));
      const two = await send(from(second, SOL / 5n), part("two", "replay"));
      expect([one.tx.from, two.tx.from]).toEqual([wallet.address, second.address]);
      expect([one.tx.raw, two.tx.raw]).toEqual(chain.bundles[0]);
      expect(asked).toHaveLength(1);
      await expect(send(transfer(), part("other", "replay"))).rejects.toThrow(
        /without a transaction for this block/,
      );
    });

    it("signs again only after the try before can never land, under the same approval", async () => {
      chain.land = false;
      await collect();
      const sending = sendBundle();
      await sentBundles(1);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(rows()).toHaveLength(2);
      chain.height += 151n;
      chain.land = true;
      expect(await sending).toEqual({ landed: true, count: 2 });
      expect(asked).toHaveLength(1);
      expect(chain.bundles[1]).not.toEqual(chain.bundles[0]);
      expect(states().sort()).toEqual(["confirmed", "confirmed", "expired", "expired"]);
      expect(spent()).toBe(SOL / 10n);
    });

    it("says so when no try landed, and frees the limits", async () => {
      chain.land = false;
      await collect();
      const sending = sendBundle(1);
      await sentBundles(1);
      chain.height += 151n;
      expect(await sending).toMatchObject({
        landed: false,
        reason: expect.stringMatching(/higher tip/) as string,
      });
      expect(states()).toEqual(["expired", "expired"]);
      expect(spent()).toBe(0n);
    });

    it("sends nothing when it would fail as a whole, is declined or is refused", async () => {
      await collect();
      chain.bundleFailure = "transaction 2: insufficient funds";
      await expect(sendBundle()).rejects.toThrow(/would fail: transaction 2: insufficient funds/);
      expect(asked).toEqual([]);
      chain.bundleFailure = undefined;
      answer = "decline";
      await expect(sendBundle()).rejects.toThrow(/Not approved/);
      expect(rows()).toEqual([]);
      answer = "approve";
      chain.failBroadcasts.push(new SolanaRefusedError("The bundle was refused: busy"));
      expect(await sendBundle()).toEqual({
        landed: false,
        count: 2,
        reason: "The bundle was refused: busy",
      });
      expect(states()).toEqual(["refused", "refused"]);
      expect(spent()).toBe(0n);
    });

    it("finishes after a crash with the bytes it signed, without asking again", async () => {
      chain.land = false;
      await collect();
      const stop = new AbortController();
      const outcome = expect(sendBundle(2, stop.signal)).rejects.toMatchObject({ code: "stopped" });
      await sentBundles(1);
      stop.abort();
      await outcome;
      const { solanaPipeline } = runner.ctx;
      solanaPipeline.closeBundle("run", "bundle");
      expect(solanaPipeline.bundleSigned("run", "bundle")).toBe(true);
      chain.land = true;
      expect(await sendBundle()).toEqual({ landed: true, count: 2 });
      expect(new Set(chain.bundles.map((wires) => wires.join())).size).toBe(1);
      expect(asked).toHaveLength(1);
      expect(rows()).toHaveLength(2);
    });

    it("never takes a part for the whole, and never sends one again alone", async () => {
      chain.land = false;
      await collect();
      const sending = sendBundle();
      const outcome = expect(sending).rejects.toMatchObject({
        outcomeUnknown: true,
        message: expect.stringMatching(/transaction 1 of 2/) as string,
      });
      await sentBundles(1);
      const [one] = runner.ctx.pipeline.store.ofBundle("run", "bundle");
      await expect(runner.ctx.solanaPipeline.resend(one?.id ?? "")).rejects.toThrow(
        /part of a bundle/,
      );
      chain.statusOf = (signature) =>
        signature === one?.hash ? { commitment: "confirmed", failure: undefined } : undefined;
      chain.height += 151n;
      await outcome;
      expect(states().sort()).toEqual(["confirmed", "expired"]);
      expect(chain.bundles).toHaveLength(1);
      expect(chain.sent).toEqual([]);
    });

    it("gives a bundle that creates an account one try", async () => {
      const { solanaPipeline } = runner.ctx;
      solanaPipeline.openBundle("run", "bundle");
      await solanaPipeline.sendCreating(
        { purpose: "transfer", chainKey: "solana-fork", wallet, to: FRIEND },
        part("new", "collect"),
        (account) =>
          Promise.resolve({
            instructions: [
              getCreateAccountInstruction({
                payer: createNoopSigner(address(wallet.address)),
                newAccount: createNoopSigner(address(account)),
                lamports: 1_000n,
                space: 0,
                programAddress: SYSTEM_PROGRAM_ADDRESS,
              }),
            ],
            spends: [],
            rent: 1_000n,
            title: "Create",
            lines: [],
            describe: ({ token, amount }) => `${amount.toString()} of ${token}`,
          }),
      );
      chain.land = false;
      const sending = sendBundle(5);
      await sentBundles(1);
      chain.height += 151n;
      expect(await sending).toMatchObject({ landed: false });
      expect(chain.bundles).toHaveLength(1);
      expect(new Map(asked[0]?.lines).get("If it does not land")).toMatch(/signs only once/);
    });
  });

  describe("a batch", () => {
    const sendBatch = (
      builds: readonly (() => Promise<SolanaWriteIntent | undefined>)[],
      { stopOnFailure = false, stepKey = step.stepKey } = {},
    ) =>
      runner.ctx.solanaPipeline.sendBatch(
        builds.map((build, seq) => ({
          target: { purpose: "transfer", chainKey: "solana-fork", wallet, to: FRIEND },
          origin: { ...step, stepKey, seq },
          build,
        })),
        {
          runId: step.runId,
          signal: undefined,
          stopOnFailure,
          dialog: (ready) => ({
            title: `Send ${String(ready.length)}`,
            lines: ready.map((at) => [`${String(at + 1)}.`, "a transfer"]),
            describe: ({ token, amount }) => `${amount.toString()} of ${token}`,
          }),
        },
      );
    const sending = (lamports: bigint) => () => Promise.resolve(transfer(lamports));
    const statuses = (outcomes: readonly { readonly status: string }[]) =>
      outcomes.map(({ status }) => status);

    it("asks once, adds everything up, and signs each transaction on its own", async () => {
      chain.simulations = [{ changes: { fee: 5_000n, sol: -10n, tokens: new Map() } }];
      const outcomes = await sendBatch([
        sending(10n),
        sending(20n),
        () => Promise.resolve(undefined),
      ]);
      expect(statuses(outcomes)).toEqual(["sent", "sent", "skipped"]);
      expect(asked).toHaveLength(1);
      expect(asked[0]?.lines).toEqual([
        ["1.", "a transfer"],
        ["2.", "a transfer"],
        ["Leaves your wallet", "20 of native"],
        ["Network fees", "0.00001 SOL"],
        ["Simulation", "Each succeeded on its own"],
      ]);
      expect(new Set(chain.sent).size).toBe(2);
      expect(spent()).toBe(30n);
    });

    it("goes on past a failure, before or after the dialog, unless told to stop", async () => {
      const broken = () => Promise.reject(new Error("no route"));
      expect(statuses(await sendBatch([broken, sending(1n)]))).toEqual(["failed", "sent"]);

      // The third simulation of each pair of items is the one right before signing.
      const ok = {};
      const moved = { failure: "the price moved" };
      chain.simulations = [ok, ok, ok, ok, moved, ok];
      const late = await sendBatch([sending(2n), sending(3n)], { stepKey: "two" });
      expect(statuses(late)).toEqual(["failed", "sent"]);

      chain.simulations = [ok, ok, ok, ok, moved, ok];
      const stopping = { stopOnFailure: true, stepKey: "three" };
      expect(statuses(await sendBatch([sending(4n), sending(5n)], stopping))).toEqual([
        "failed",
        "skipped",
      ]);
      expect(chain.sent).toHaveLength(2);
    });

    it("sends nothing when declined, and needs the password for the sum above a limit", async () => {
      answer = "decline";
      await expect(sendBatch([sending(1n), sending(2n)])).rejects.toThrow(/Not approved/);
      expect(chain.sent).toEqual([]);
      answer = "approve";
      password = TEST_PASSWORD;
      // Each is within 1 SOL per transaction, but six of them pass 5 SOL in 24 hours.
      const six = Array.from({ length: 6 }, () => sending((SOL * 9n) / 10n));
      expect(statuses(await sendBatch(six))).toEqual(Array.from({ length: 6 }, () => "sent"));
      expect(asked[1]?.stepUp).toMatch(/above your limit for 24 hours/);
    });

    it("a resumed batch does not send again what it sent, and asks only for the rest", async () => {
      await sendBatch([sending(1n)]);
      const build = vi.fn(sending(1n));
      expect(statuses(await sendBatch([build, sending(2n)]))).toEqual(["sent", "sent"]);
      expect(build).not.toHaveBeenCalled();
      expect(asked.map(({ title }) => title)).toEqual(["Send 1", "Send 1"]);
      expect(asked[1]?.lines[0]).toEqual(["2.", "a transfer"]);
      expect(chain.sent).toHaveLength(2);
    });

    it("stops everything when the run is stopped or a result is unknown", async () => {
      onAsk = () => {
        runner.ctx.emergency.press("test");
      };
      await expect(sendBatch([sending(1n), sending(2n)])).rejects.toMatchObject({ code: "killed" });
      expect(chain.sent).toEqual([]);
    });
  });
});

describe("Solana fees, changes and errors", () => {
  it("takes the 75th percentile of recent fees, with a cap", () => {
    expect(priorityPrice([], 1_000n)).toBe(0n);
    expect(priorityPrice([1n, 4n, 2n, 3n, 5n], 1_000n)).toBe(4n);
    // 0.005 SOL at most: 5,000,000 lamports over 1,000,000 units is 5 lamports a unit.
    expect(priorityPrice([10n ** 15n], 1_000_000n)).toBe(5_000_000n);
  });

  it("adds up a wallet's token accounts and leaves others' out", () => {
    const balance = (owner: string, amount: string) => ({
      mint: MINT,
      owner,
      uiTokenAmount: { amount, decimals: 6 },
    });
    const changes = walletChanges(
      {
        fee: 5_000n,
        preBalances: [100_000n, 0n],
        postBalances: [60_000n, 35_000n],
        preTokenBalances: [balance("me", "10"), balance("me", "5")],
        postTokenBalances: [balance("me", "8"), balance("other", "7")],
      },
      "me",
    );
    expect(changes).toEqual({
      fee: 5_000n,
      sol: -35_000n,
      tokens: new Map([[MINT, { raw: -7n, decimals: 6 }]]),
    });
    expect(() => walletChanges({ fee: null, preBalances: null, postBalances: null }, "me")).toThrow(
      /does not report balance changes/,
    );
  });

  it("words the usual failures", () => {
    expect(failureText("AccountNotFound", null)).toMatch(/no SOL on this network/);
    expect(failureText({ InsufficientFundsForRent: { account_index: 1 } }, null)).toMatch(/rent/);
    expect(
      failureText({ InstructionError: [0, { Custom: 1n }] }, [
        "Program X invoke [1]",
        "Program log: Error: insufficient funds",
      ]),
    ).toBe('Error: insufficient funds ({"InstructionError":[0,{"Custom":"1"}]})');
  });
});
