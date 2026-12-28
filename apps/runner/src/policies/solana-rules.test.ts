import type { SolanaAddress } from "@hilo/graph";
import { address, createNoopSigner } from "@solana/kit";
import { getAssignInstruction, getTransferSolInstruction } from "@solana-program/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeSolanaChain } from "../testing/fake-solana-chain";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import { solanaWallet } from "../testing/solana-harness";
import type { SolanaWalletOfIntent, SolanaWriteIntent } from "../tx/solana-pipeline";
import { solanaFacts } from "./facts";
import type { RuleInput } from "./rule";
import type { RuleView } from "./rule-service";

/** Public sample addresses (the Solana cookbook's vector). */
const FRIEND = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
const STRANGER = "7QPgyQwNLqnoSwHEuK8wKy2Y3Ani6EHoZRihTuWkwxbc" as SolanaAddress;
const FORK = "solana-fork";
const FEE = 5_000n;
const TIP = 1_000_000n;

describe("auto-signing rules on Solana (ADR-0028 §C)", () => {
  let runner: TestRunner;
  let chain: FakeSolanaChain;
  let wallet: SolanaWalletOfIntent;
  /** How many dialogs opened: each is declined. */
  let asked: number;

  beforeEach(async () => {
    chain = new FakeSolanaChain();
    asked = 0;
    runner = await startTestRunner({}, { solanaChain: chain, pollMs: 5 });
    await runner.setUpVault();
    const { id } = solanaWallet(runner, "Main");
    const { index, address: at, label, vault } = runner.ctx.wallets.getSolana(id);
    wallet = { id, index, address: at, label, vault };
    runner.ctx.hub.add({
      send: (data) => {
        const { type, request } = JSON.parse(data) as {
          type: string;
          request: { id: string; digest: string };
        };
        if (type === "confirm") {
          asked += 1;
          void runner.ctx.broker
            .decide(request.id, { approve: false, digest: request.digest })
            .catch(() => undefined);
        }
      },
    });
    vi.spyOn(runner.ctx.runs, "scriptOf").mockReturnValue({ id: "scr", hash: "v1" });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await runner.close();
  });

  const input = (change: Partial<RuleInput> = {}): RuleInput => ({
    name: "Pay a friend",
    vault: "development",
    networks: [FORK],
    wallets: [wallet.id],
    actions: ["transfer"],
    anyToken: false,
    caps: [{ chain: FORK, token: "native", perTx: "0.01", perDay: "0.025", total: "0.04" }],
    recipients: { any: false, ownWallets: false, addresses: [FRIEND] },
    scripts: "any",
    overrideLimits: false,
    hours: 24,
    ...change,
  });

  async function save(change: Partial<RuleInput> = {}): Promise<RuleView> {
    const answer = await runner.call("POST", "/api/v1/auto-signing/rules", {
      rule: input(change),
      password: TEST_PASSWORD,
    });
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json<RuleView>();
  }

  const used = async (): Promise<bigint> => {
    const { rules } = (await runner.call("GET", "/api/v1/auto-signing")).json<{
      rules: RuleView[];
    }>();
    return BigInt(rules[0]?.caps[0]?.spentTotal ?? "-1");
  };

  const pay = (lamports = 10_000_000n, to = FRIEND, declared = to): SolanaWriteIntent => ({
    purpose: "transfer",
    chainKey: FORK,
    wallet,
    to: declared,
    instructions: [
      getTransferSolInstruction({
        source: createNoopSigner(address(wallet.address)),
        destination: address(to),
        amount: lamports,
      }),
    ],
    spends: [{ token: "native", amount: lamports }],
    title: "Send",
    lines: [],
    describe: ({ token, amount }) => `${amount.toString()} of ${token}`,
  });

  let count = 0;
  const step = () => ({
    runId: "run-1",
    stepKey: `s${String((count += 1))}`,
    seq: 0,
    confirmations: 1,
  });
  const send = (intent: SolanaWriteIntent) => runner.ctx.solanaPipeline.send(intent, step());

  it("signs what a rule covers, and asks for the rest", async () => {
    await save();
    const { tx } = await send(pay());
    expect(asked).toBe(0);
    expect(tx.summary.lines).toContainEqual(["Matched rule", "Pay a friend"]);
    expect(await used()).toBe(10_000_000n + FEE);

    const own = address(wallet.address);
    const outside: SolanaWriteIntent[] = [
      pay(10_000_001n),
      pay(1n, STRANGER),
      // Names the friend, pays someone else.
      pay(1n, STRANGER, FRIEND),
      {
        ...pay(1n),
        instructions: [
          ...pay(1n).instructions,
          getAssignInstruction({
            account: createNoopSigner(own),
            programAddress: address(STRANGER),
          }),
        ],
      },
    ];
    for (const [at, intent] of outside.entries()) {
      await expect(send(intent)).rejects.toThrow(/Not approved/);
      expect(asked).toBe(at + 1);
    }
    expect(chain.sent).toHaveLength(1);
  });

  it("never signs when the simulation of the final bytes fails, and gives the charge back", async () => {
    await save();
    chain.simulations = [{}, {}, { failure: "insufficient funds" }];
    await expect(send(pay())).rejects.toThrow(/insufficient funds/);
    expect(asked).toBe(0);
    expect(chain.sent).toEqual([]);
    expect(await used()).toBe(0n);
  });

  it("reads who receives newly minted tokens", async () => {
    const mint = { ...pay(), purpose: "mint-to", to: STRANGER, spends: [] } as const;
    const facts = await solanaFacts(mint, FEE, { id: "scr", hash: "v1" });
    expect(facts).toMatchObject({ actions: ["create-token"], recipient: STRANGER });
  });

  it("reads what a swap buys, and leaves out a new token's first buy", async () => {
    const swap: SolanaWriteIntent = {
      ...pay(),
      purpose: "swap",
      receives: { token: STRANGER, amount: 1n },
    };
    const script = { id: "scr", hash: "v1" };
    expect((await solanaFacts(swap, FEE, script))?.buys).toBe(STRANGER);
    const create: SolanaWriteIntent = { ...swap, purpose: "create-token" };
    expect((await solanaFacts(create, FEE, script))?.buys).toBeUndefined();
  });

  describe("a batch", () => {
    const sell = (amounts: readonly bigint[], stopOnFailure = false) =>
      runner.ctx.solanaPipeline.sendBatch(
        amounts.map((lamports) => ({
          target: { purpose: "transfer", chainKey: FORK, wallet, to: FRIEND },
          origin: step(),
          build: () => Promise.resolve(pay(lamports)),
        })),
        {
          runId: "run-1",
          signal: undefined,
          stopOnFailure,
          dialog: () => ({ title: "Sell", lines: [], describe: pay().describe }),
        },
      );

    it("needs its own action, and is signed whole or asked whole", async () => {
      await save();
      await expect(sell([1n, 2n])).rejects.toThrow(/Not approved/);
      expect(asked).toBe(1);
      await save({ name: "Batches", actions: ["batch-sell"] });
      const outcomes = await sell([1n, 2n]);
      expect(outcomes.map(({ status }) => status)).toEqual(["sent", "sent"]);
      expect(asked).toBe(1);
      // The third is above what is left for 24 hours: one dialog for all three, none signed.
      await expect(sell([10_000_000n, 10_000_000n, 10_000_000n])).rejects.toThrow(/Not approved/);
      expect(asked).toBe(2);
      expect(chain.sent).toHaveLength(2);
    });

    it("stops at the rest when the rule is changed half way", async () => {
      const { id } = await save({ actions: ["batch-sell"] });
      const { ruleService, keystore } = runner.ctx;
      const sign = keystore.signSolanaTransaction.bind(keystore);
      let edited: Promise<unknown> | undefined;
      vi.spyOn(keystore, "signSolanaTransaction").mockImplementationOnce((...args) => {
        const caps = [{ chain: FORK, token: "native", perTx: "0.000000001" } as const];
        edited = ruleService.update(id, input({ actions: ["batch-sell"], caps }), TEST_PASSWORD);
        return sign(...args);
      });
      const blockhash = chain.latestBlockhash.bind(chain);
      vi.spyOn(chain, "latestBlockhash").mockImplementation(async () => {
        await edited;
        return blockhash();
      });
      const outcomes = await sell([1_000n, 2_000n]);
      expect(outcomes.map(({ status }) => status)).toEqual(["sent", "failed"]);
      expect(chain.sent).toHaveLength(1);
      // What was not signed was given back. (The total starts again with the edit; the day does not.)
      const [rule] = ruleService.list();
      expect(rule?.caps[0]?.spentToday).toBe(String(1_000n + FEE));
    });

    it("gives back what it charged for those it did not sign", async () => {
      await save({ actions: ["batch-sell"] });
      const sign = runner.ctx.keystore.signSolanaTransaction.bind(runner.ctx.keystore);
      vi.spyOn(runner.ctx.keystore, "signSolanaTransaction")
        .mockImplementationOnce(sign)
        .mockImplementationOnce(() => {
          throw new Error("no signature");
        });
      const outcomes = await sell([1_000n, 2_000n, 4_000n], true);
      expect(outcomes.map(({ status }) => status)).toEqual(["sent", "failed", "skipped"]);
      expect(await used()).toBe(1_000n + FEE);
    });
  });

  describe("a bundle", () => {
    async function bundle(): Promise<unknown> {
      const { solanaPipeline } = runner.ctx;
      const key = `bundle-${String((count += 1))}`;
      solanaPipeline.openBundle("run-1", key);
      for (const lamports of [1_000_000n, 2_000_000n]) {
        await solanaPipeline.send(pay(lamports), { ...step(), bundle: { key, phase: "collect" } });
      }
      return solanaPipeline.sendBundle(
        { key, tip: TIP, tipAccount: STRANGER, tries: 2 },
        { ...step(), stepKey: key },
      );
    }

    it("needs a rule for bundles and for what is inside, and counts the tip", async () => {
      for (const actions of [["transfer"], ["bundle"]] as const) {
        await save({ name: actions[0], actions: [...actions] });
      }
      await expect(bundle()).rejects.toThrow(/Not approved/);
      expect(asked).toBe(1);
      for (const { id } of runner.ctx.rules.list()) {
        runner.ctx.ruleService.remove(id);
      }
      await save({ actions: ["bundle", "transfer"] });
      expect(await bundle()).toEqual({ landed: true, count: 2 });
      expect(asked).toBe(1);
      expect(await used()).toBe(3_000_000n + TIP + 2n * FEE);
    });

    it("is charged once however often it is sent, and not at all if it is never signed", async () => {
      await save({ actions: ["bundle", "transfer"] });
      vi.spyOn(runner.ctx.keystore, "signSolanaTransaction").mockImplementationOnce(() => {
        throw new Error("no signature");
      });
      await expect(bundle()).rejects.toThrow(/no signature/);
      expect(await used()).toBe(0n);
      expect(chain.bundles).toEqual([]);
    });
  });
});
