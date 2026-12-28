import { GraphSchema } from "@hilo/graph";
import { encodeFunctionData, erc20Abi, maxUint256, parseEther, type Address } from "viem";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeChain } from "../testing/fake-chain";
import {
  startTestRunner,
  TEST_MAINNET_PASSWORD,
  TEST_PASSWORD,
  type TestRunner,
} from "../testing/runner";
import type { WalletOfIntent, WriteIntent } from "../tx/pipeline";
import type { RuleInput } from "./rule";
import type { RuleView } from "./rule-service";
import { EVERYTHING } from "./rules";

const FRIEND: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const STRANGER: Address = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const TOKEN: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const BASE = "anvil-base-fork";
const RULES = "/api/v1/auto-signing/rules";
const HOUR = 3_600_000;

describe("auto-signing rules (ADR-0028 §C)", () => {
  let runner: TestRunner;
  let chain: FakeChain;
  let wallet: WalletOfIntent;
  /** The dialogs that opened: each is declined. */
  let asked: { stepUp: string | undefined; lines: readonly (readonly string[])[] }[];

  function listen(): void {
    runner.ctx.hub.add({
      send: (data) => {
        const message = JSON.parse(data) as {
          type: string;
          request: (typeof asked)[number] & { id: string; digest: string };
        };
        if (message.type === "confirm") {
          const { id, digest } = message.request;
          asked.push(message.request);
          void runner.ctx.broker.decide(id, { approve: false, digest }).catch(() => undefined);
        }
      },
    });
    // These transactions belong to a run of this script.
    vi.spyOn(runner.ctx.runs, "scriptOf").mockReturnValue({ id: "scr", hash: "v1" });
    // No network runs here: without this, every send waits for the retries of a refused connection.
    vi.spyOn(runner.ctx.chains, "dex").mockRejectedValue(new Error("No exchange."));
  }

  beforeEach(async () => {
    chain = new FakeChain();
    asked = [];
    runner = await startTestRunner({}, { chain: () => chain, pollMs: 5 });
    await runner.setUpVault();
    const { id } = (await runner.call("POST", "/api/v1/wallets", { label: "Main" })).json<{
      id: string;
    }>();
    const { index, address, label, vault } = runner.ctx.wallets.getEvm(id);
    wallet = { id, index, address, label, vault };
    listen();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await runner.close();
  });

  const input = (change: Partial<RuleInput> = {}): RuleInput => ({
    name: "Pay a friend",
    vault: "development",
    networks: [BASE],
    wallets: [wallet.id],
    actions: ["transfer"],
    anyToken: false,
    caps: [{ chain: BASE, token: "native", perTx: "0.1", perDay: "0.25", total: "0.4" }],
    recipients: { any: false, ownWallets: false, addresses: [FRIEND] },
    scripts: "any",
    overrideLimits: false,
    hours: 24,
    ...change,
  });

  async function save(change: Partial<RuleInput> = {}): Promise<RuleView> {
    const answer = await runner.call("POST", RULES, {
      rule: input(change),
      password: TEST_PASSWORD,
    });
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json<RuleView>();
  }

  const list = async (): Promise<RuleView[]> =>
    (await runner.call("GET", "/api/v1/auto-signing")).json<{ rules: RuleView[] }>().rules;

  const resume = (rules: string[], password = TEST_PASSWORD, schedules: string[] = []) =>
    runner.call("POST", "/api/v1/auto-signing/resume", {
      vault: "development",
      rules,
      schedules,
      password,
    });

  function pay(eth = "0.05", change: Partial<WriteIntent> = {}): WriteIntent {
    const value = parseEther(eth);
    return {
      purpose: "transfer",
      chainKey: BASE,
      wallet,
      to: FRIEND,
      data: "0x",
      value,
      spends: [{ token: "native", amount: value }],
      title: "Send",
      lines: [],
      describe: (spend) => `${spend.amount.toString()} wei`,
      ...change,
    };
  }

  let step = 0;
  const send = (intent: WriteIntent) =>
    runner.ctx.pipeline.send(intent, {
      runId: "run-1",
      stepKey: `s${String((step += 1))}`,
      seq: 0,
      confirmations: 1,
    });

  /** It asked with the usual dialog, and nothing was signed. */
  async function asks(intent: WriteIntent): Promise<void> {
    const before = asked.length;
    const sent = chain.sent.length;
    await expect(send(intent)).rejects.toThrow(/Not approved/);
    expect(asked).toHaveLength(before + 1);
    expect(chain.sent).toHaveLength(sent);
  }

  it("signs what a rule covers without asking, and says which rule", async () => {
    const rule = await save();
    const { tx } = await send(pay());
    expect(asked).toEqual([]);
    expect(tx.state).toBe("confirmed");
    expect(tx.summary.lines).toContainEqual(["Matched rule", "Pay a friend"]);
    expect(tx.summary.meta).toMatchObject({ rule: rule.id });
    const [after] = await list();
    expect(after?.signedToday).toBe(1);
    // The value, and the most the network fee could be.
    expect(BigInt(after?.caps[0]?.spentTotal ?? "0")).toBeGreaterThan(parseEther("0.05"));
  });

  it("keeps signing after the vault locked itself", async () => {
    await save();
    runner.ctx.keystore.lock("inactivity");
    await send(pay());
    expect(asked).toEqual([]);
    expect(runner.ctx.keystore.status()).toMatchObject({ state: "locked" });
  });

  it("asks as usual for anything outside the rule", async () => {
    await save();
    await asks(pay("0.05", { to: STRANGER }));
    await asks(pay("0.05", { chainKey: "sepolia" }));
    // A call where a plain transfer should be: what it does is not known.
    await asks(pay("0.05", { data: "0x01" }));
    // Says one amount, sends another: refused before anyone is asked.
    const lies = pay("0.05", { spends: [{ token: "native", amount: 1n }] });
    await expect(send(lies)).rejects.toThrow(/sends more of the native coin/);
    expect(asked.flatMap(({ lines }) => lines).some(([name]) => name === "Auto-signing")).toBe(
      false,
    );
  });

  it("asks for what a person does in Hilo, even under a rule for everything", async () => {
    await runner.ctx.ruleService.everything(
      { vault: "development", overrideLimits: true, hours: 24 },
      TEST_PASSWORD,
    );
    const clicked = { runId: undefined, stepKey: undefined, seq: 0, confirmations: 1 };
    await expect(runner.ctx.pipeline.send(pay(), clicked)).rejects.toThrow(/Not approved/);
    expect(asked).toHaveLength(1);
  });

  it("never signs an unlimited approval, or anything whose simulation failed", async () => {
    await runner.ctx.ruleService.everything(
      { vault: "development", overrideLimits: true, hours: 24 },
      TEST_PASSWORD,
    );
    const approve = (amount: bigint): WriteIntent =>
      pay("0", {
        purpose: "approve",
        to: TOKEN,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "approve",
          args: [STRANGER, amount],
        }),
        spends: [],
        approval: { token: TOKEN, amount },
      });
    await expect(send(approve(maxUint256))).rejects.toThrow();
    expect(chain.sent).toHaveLength(0);
    const dialogs = asked.length;
    await send(approve(5n));
    expect(asked).toHaveLength(dialogs);
    expect(chain.sent).toHaveLength(1);

    chain.revert = "out of luck";
    await expect(send(pay())).rejects.toThrow(/out of luck/);
    expect(asked).toHaveLength(dialogs);
    expect(chain.sent).toHaveLength(1);
  });

  describe("caps", () => {
    it("asks above one, and the dialog says which", async () => {
      await save();
      await asks(pay("0.11"));
      expect(asked[0]?.lines).toContainEqual([
        "Auto-signing",
        '"Pay a friend" does not allow more than 0.1 ETH per transaction',
      ]);
      await send(pay("0.1"));
      await send(pay("0.1"));
      await asks(pay("0.1"));
      expect(asked[1]?.lines.at(-1)?.[1]).toMatch(/more than 0\.25 ETH in 24 hours/);
    });

    it("two sends at once cannot both use what is left", async () => {
      await save({
        caps: [{ chain: BASE, token: "native", perTx: "0.1", perDay: "0.15", total: "0.15" }],
      });
      const results = await Promise.allSettled([send(pay("0.1")), send(pay("0.1"))]);
      expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(chain.sent).toHaveLength(1);
    });

    it("gives back what it charged when nothing was signed", async () => {
      await save();
      vi.spyOn(runner.ctx.keystore, "signTransaction").mockImplementationOnce(() => {
        throw new Error("no signature");
      });
      await expect(send(pay("0.1"))).rejects.toThrow(/no signature/);
      expect((await list())[0]?.caps[0]?.spentTotal).toBe("0");
    });

    it("charges the narrowest of the rules that match", async () => {
      const wide = await save({ name: "Wide", wallets: "any", scripts: "any", anyToken: true });
      const tight = await save({ name: "Tight" });
      await send(pay());
      const used = new Map((await list()).map(({ id, signedToday }) => [id, signedToday]));
      expect(used).toEqual(
        new Map([
          [wide.id, 0],
          [tight.id, 1],
        ]),
      );
    });
  });

  describe("spending limits", () => {
    const limit = parseEther("0.01");

    it("still apply: above one the dialog asks for the password", async () => {
      await save();
      runner.ctx.limits.set(31_337, "native", { perTx: limit, perDay: limit * 10n });
      await asks(pay("0.05"));
      expect(asked[0]?.stepUp).toMatch(/above your limit per transaction/);
      await send(pay("0.01"));
      expect(asked).toHaveLength(1);
    });

    it("give way to a rule that overrides them, within its own caps", async () => {
      await save({ overrideLimits: true });
      runner.ctx.limits.set(31_337, "native", { perTx: limit, perDay: limit * 10n });
      await send(pay("0.05"));
      expect(asked).toEqual([]);
      await asks(pay("0.11"));
    });
  });

  describe("stopping", () => {
    it("a pause stops it at once, and only the password resumes it", async () => {
      const { id } = await save();
      expect((await runner.call("POST", `${RULES}/${id}/pause`)).json()).toMatchObject({
        state: "paused",
        reason: "Paused in the editor.",
      });
      await asks(pay());
      expect((await resume([id], "not the password")).statusCode).toBe(401);
      await asks(pay());
      expect((await resume([id])).statusCode).toBe(200);
      const dialogs = asked.length;
      await send(pay());
      expect(asked).toHaveLength(dialogs);
      expect((await resume([id])).statusCode).toBe(409);
    });

    it("stops one that was already charged but not signed yet", async () => {
      const { id } = await save();
      const permit = runner.ctx.rules.permit.bind(runner.ctx.rules);
      vi.spyOn(runner.ctx.rules, "permit").mockImplementationOnce((request) => {
        const answer = permit(request);
        runner.ctx.policies.pause(id, "Paused meanwhile.");
        return answer;
      });
      await expect(send(pay())).rejects.toThrow(/stopped before this was signed/);
      expect(chain.sent).toEqual([]);
      expect((await list())[0]?.caps[0]?.spentTotal).toBe("0");
    });

    it("does not sign under the old terms once the rule was changed", async () => {
      const { id } = await save();
      const permit = runner.ctx.rules.permit.bind(runner.ctx.rules);
      let edited: Promise<unknown> | undefined;
      vi.spyOn(runner.ctx.rules, "permit").mockImplementationOnce((request) => {
        const answer = permit(request);
        edited = runner.ctx.ruleService.update(
          id,
          input({ caps: [{ chain: BASE, token: "native", perTx: "0.001" }] }),
          TEST_PASSWORD,
        );
        return answer;
      });
      const nonce = chain.pendingNonce.bind(chain);
      vi.spyOn(chain, "pendingNonce").mockImplementation(async (...args) => {
        await edited;
        return nonce(...args);
      });
      await expect(send(pay())).rejects.toThrow(/changed or stopped before this was signed/);
      expect(chain.sent).toEqual([]);
      expect((await list())[0]).toMatchObject({ state: "active", signedToday: 0 });
    });

    it("signs what was waiting while the same rule was only renewed", async () => {
      const { id } = await save();
      const permit = runner.ctx.rules.permit.bind(runner.ctx.rules);
      let renewed: Promise<unknown> | undefined;
      vi.spyOn(runner.ctx.rules, "permit").mockImplementationOnce((request) => {
        const answer = permit(request);
        renewed = runner.ctx.ruleService.renew(id, 24, TEST_PASSWORD);
        return answer;
      });
      const nonce = chain.pendingNonce.bind(chain);
      vi.spyOn(chain, "pendingNonce").mockImplementation(async (...args) => {
        await renewed;
        return nonce(...args);
      });
      await send(pay());
      expect(chain.sent).toHaveLength(1);
    });

    describe("while the password is being checked", () => {
      /** Does this once the password was right, just before the rule would start. */
      function meanwhile(stop: () => Promise<unknown>): void {
        const { keystore } = runner.ctx;
        const hold = keystore.holdForGrants.bind(keystore);
        vi.spyOn(keystore, "holdForGrants").mockImplementationOnce(async (...args) => {
          await hold(...args);
          await stop();
        });
      }
      const pauseAll = () => runner.call("POST", "/api/v1/auto-signing/pause-all");
      const renew = (id: string) =>
        runner.call("POST", `${RULES}/${id}/renew`, { hours: 24, password: TEST_PASSWORD });

      async function staysStopped(id: string, state: string | undefined): Promise<void> {
        expect((await list()).find((rule) => rule.id === id)?.state).toBe(state);
        expect(runner.ctx.keystore.holdsGrant(id)).toBe(false);
        await asks(pay());
      }

      it("a pause wins over a renewal and over an edit", async () => {
        const { id } = await save();
        meanwhile(() => runner.call("POST", `${RULES}/${id}/pause`));
        expect((await renew(id)).statusCode).toBe(409);
        await staysStopped(id, "paused");
        meanwhile(pauseAll);
        const body = { rule: input(), password: TEST_PASSWORD };
        expect((await runner.call("PUT", `${RULES}/${id}`, body)).statusCode).toBe(409);
        await staysStopped(id, "paused");
      });

      it("a pause wins over resuming, even of what is already paused", async () => {
        const { id } = await save();
        await pauseAll();
        meanwhile(pauseAll);
        expect((await resume([id])).statusCode).toBe(409);
        await staysStopped(id, "paused");
      });

      it("a pause of everything stops a rule that is being made", async () => {
        meanwhile(pauseAll);
        const made = await runner.call("POST", RULES, { rule: input(), password: TEST_PASSWORD });
        expect(made.statusCode).toBe(409);
        expect(await list()).toEqual([]);
        await asks(pay());
      });

      it("a deleted rule does not come back", async () => {
        const { id } = await save();
        meanwhile(() => runner.call("DELETE", `${RULES}/${id}`));
        expect((await renew(id)).statusCode).toBe(409);
        await staysStopped(id, undefined);
      });

      it("nor while the tokens of its new version are read", async () => {
        const { id } = await save();
        vi.spyOn(runner.ctx.chains, "tokenInfo").mockImplementationOnce(async () => {
          await runner.call("DELETE", `${RULES}/${id}`);
          return { symbol: "USDC", decimals: 6 } as never;
        });
        const native = { chain: BASE, token: "native", perTx: "0.1" } as const;
        const answer = await runner.call("PUT", `${RULES}/${id}`, {
          rule: input({ caps: [native, { chain: BASE, token: TOKEN, perTx: "1" }] }),
          password: TEST_PASSWORD,
        });
        expect(answer.statusCode, answer.body).toBe(409);
        await staysStopped(id, undefined);
      });

      it("an edit that lost to a pause leaves a rule resumed since as it is", async () => {
        const { id } = await save();
        vi.spyOn(runner.ctx.chains, "tokenInfo").mockImplementationOnce(async () => {
          await runner.call("POST", `${RULES}/${id}/pause`);
          expect((await resume([id])).statusCode).toBe(200);
          return { symbol: "USDC", decimals: 6 } as never;
        });
        const native = { chain: BASE, token: "native", perTx: "0.1" } as const;
        const answer = await runner.call("PUT", `${RULES}/${id}`, {
          rule: input({ caps: [native, { chain: BASE, token: TOKEN, perTx: "1" }] }),
          password: TEST_PASSWORD,
        });
        expect(answer.statusCode, answer.body).toBe(409);
        await send(pay());
        expect(asked).toEqual([]);
      });

      it("the kill switch wins, even if it was reset at once", async () => {
        const { id } = await save();
        meanwhile(() => {
          runner.ctx.emergency.press("test");
          return Promise.resolve();
        });
        expect((await renew(id)).body).toMatch(/kill switch is on/);
        runner.ctx.emergency.reset();
        await staysStopped(id, "paused");
        meanwhile(() => {
          runner.ctx.emergency.press("test");
          runner.ctx.emergency.reset();
          return Promise.resolve();
        });
        expect((await renew(id)).statusCode).toBe(409);
        await staysStopped(id, "paused");
      });
    });

    it("a lock by hand and the kill switch pause every rule", async () => {
      const { id } = await save();
      await runner.call("POST", "/api/v1/keystore/lock");
      expect((await list())[0]).toMatchObject({
        state: "paused",
        reason: "The vault was locked by hand.",
      });
      expect((await resume([id])).statusCode).toBe(200);
      runner.ctx.emergency.press("test");
      expect((await list())[0]?.state).toBe("paused");
      expect((await resume([id])).statusCode).toBe(409);
      const made = await runner.call("POST", RULES, { rule: input(), password: TEST_PASSWORD });
      expect(made.statusCode).toBe(409);
    });

    it("a restart pauses it, and resuming keeps its expiry and what it spent", async () => {
      const { id, expiresAt } = await save();
      await send(pay("0.1"));
      await send(pay("0.1"));
      const spent = (await list())[0]?.caps[0]?.spentTotal;
      await runner.close({ keep: true });
      chain = new FakeChain();
      runner = await startTestRunner({}, { chain: () => chain, pollMs: 5 }, runner.dir);
      listen();
      expect((await list())[0]).toMatchObject({
        id,
        expiresAt,
        state: "paused",
        reason: "The runner restarted.",
      });
      expect((await resume([id])).statusCode).toBe(200);
      const [back] = await list();
      expect(back).toMatchObject({ state: "active", expiresAt });
      expect(back?.caps[0]?.spentTotal).toBe(spent);
      await expect(send(pay("0.1"))).rejects.toThrow();
      expect(chain.sent).toEqual([]);
    });

    it("expires, stays listed, and renewing starts its total again", async () => {
      const { id } = await save();
      await send(pay("0.1"));
      vi.useFakeTimers({ now: Date.now() + 25 * HOUR, toFake: ["Date"] });
      expect((await list())[0]?.state).toBe("expired");
      expect(runner.ctx.keystore.holdsGrant(id)).toBe(false);
      expect((await resume([id])).statusCode).toBe(409);
      const renew = (hours: number) =>
        runner.call("POST", `${RULES}/${id}/renew`, { hours, password: TEST_PASSWORD });
      expect((await renew(24 * 31)).statusCode).toBe(400);
      expect((await renew(24 * 30)).json()).toMatchObject({ state: "active" });
      expect((await list())[0]?.caps[0]?.spentTotal).toBe("0");
    });

    it("a deleted rule is gone", async () => {
      const { id } = await save();
      expect((await runner.call("DELETE", `${RULES}/${id}`)).statusCode).toBe(200);
      expect(await list()).toEqual([]);
      expect(runner.ctx.keystore.holdsGrant(id)).toBe(false);
      await asks(pay());
      expect((await runner.call("DELETE", `${RULES}/${id}`)).statusCode).toBe(404);
    });
  });

  it("covers a wallet made later only after the next resume", async () => {
    const { id } = await save({ wallets: "any" });
    const made = runner.ctx.wallets.getEvm(runner.ctx.wallets.create("Later", "evm").id);
    const later: WalletOfIntent = {
      id: made.id,
      index: made.index,
      address: made.address,
      label: made.label,
      vault: made.vault,
    };
    await asks(pay("0.05", { wallet: later }));
    await runner.call("POST", `${RULES}/${id}/pause`);
    await resume([id]);
    await send(pay("0.05", { wallet: later }));
    expect(asked).toHaveLength(1);
  });

  describe("making one", () => {
    const refuses = async (change: Partial<RuleInput>, message: RegExp): Promise<void> => {
      const answer = await runner.call("POST", RULES, {
        rule: input(change),
        password: TEST_PASSWORD,
      });
      expect(answer.statusCode, answer.body).toBe(400);
      expect(answer.body).toMatch(message);
      expect(await list()).toEqual([]);
    };

    it("refuses one that does not hold together, and says what to change", async () => {
      await refuses({ networks: [BASE, "base"] }, /test networks or for mainnets, not both/);
      await refuses({ wallets: ["nobody"] }, /wallets of this vault/);
      await refuses({ name: " " }, /Give the rule a name/);
      await refuses({ actions: [] }, /Choose what the rule may do/);
      await refuses({ caps: [] }, /Choose the tokens/);
      for (const perTx of ["-1", "1e3", "0,5", `0.${"0".repeat(18)}9`]) {
        await refuses({ caps: [{ chain: BASE, token: "native", perTx }] }, /plain numbers/);
      }
      await refuses(
        { caps: [{ chain: "sepolia", token: "native" }] },
        /network the rule does not include/,
      );
      await refuses(
        { caps: [{ chain: BASE, token: "native", perTx: "1", perDay: "0.5" }] },
        /24 hours at least one transaction/,
      );
      await refuses({ caps: [{ chain: BASE, token: "native", perTx: "0" }] }, /above zero/);
      await refuses({ scripts: [{ id: "nope", pinned: true }] }, /Save the script/);
      await refuses({ hours: 24 * 31 }, /at most 30 days/);
      await refuses({ hours: 24 * 8, wallets: "any" }, /at most 7 days. For up to 30, .*wallet/);
    });

    it("keeps a token that is only bought without amounts, and never the coin of the fees", async () => {
      vi.spyOn(runner.ctx.chains, "tokenInfo").mockResolvedValue({
        symbol: "USDC",
        decimals: 6,
      } as never);
      const native = { chain: BASE, token: "native", perTx: "0.1" } as const;
      const rule = await save({
        caps: [native, { chain: BASE, token: TOKEN, perTx: "5", buyOnly: true }],
      });
      expect(rule.caps[1]).toMatchObject({ symbol: "USDC", buyOnly: true });
      expect(rule.caps[1]?.perTx).toBeUndefined();
      const answer = await runner.call("POST", RULES, {
        rule: input({ caps: [{ ...native, buyOnly: true }] }),
        password: TEST_PASSWORD,
      });
      expect(answer.statusCode).toBe(400);
      expect(answer.body).toMatch(/pays the network fees, so it cannot be only bought/);
    });

    it("does not sign the approval of a swap that buys something else", async () => {
      vi.spyOn(runner.ctx.chains, "tokenInfo").mockResolvedValue({
        symbol: "USDC",
        decimals: 6,
      } as never);
      const native = { chain: BASE, token: "native" } as const;
      // TOKEN has no spending limit, which alone would ask: here only what is bought may decide.
      await save({
        actions: ["swap"],
        caps: [native, { chain: BASE, token: TOKEN }],
        overrideLimits: true,
      });
      vi.spyOn(runner.ctx.chains, "dex").mockResolvedValue({ router: STRANGER } as never);
      const approve = (approvalBuys: string): WriteIntent =>
        pay("0", {
          purpose: "approve",
          to: TOKEN,
          data: encodeFunctionData({
            abi: erc20Abi,
            functionName: "approve",
            args: [STRANGER, 5n],
          }),
          spends: [],
          approval: { token: TOKEN, amount: 5n },
          approvalSpentByNextTx: true,
          approvalBuys,
        });
      await asks(approve(FRIEND));
      await send(approve("native"));
      expect(asked).toHaveLength(1);
    });

    it("needs the vault's password", async () => {
      const wrong = await runner.call("POST", RULES, { rule: input(), password: "nope" });
      expect(wrong.statusCode).toBe(401);
      expect(await list()).toEqual([]);
    });

    it("pins a saved script to its version", async () => {
      const graph = GraphSchema.parse({
        schemaVersion: 1,
        id: "scr",
        name: "Saved",
        settings: {},
        nodes: [],
        edges: [],
      });
      await runner.call("PUT", "/api/v1/scripts/scr", graph);
      const rule = await save({ scripts: [{ id: "scr", pinned: true }] });
      expect(rule.scripts).toEqual([
        { id: "scr", name: "Saved", hash: expect.any(String) as string },
      ]);
      expect(rule.changedScripts).toEqual([]);
      // The run's script has another version.
      await asks(pay());
      // Renaming it is no change; another block is, and saving the rule again covers it.
      await runner.call("PUT", "/api/v1/scripts/scr", { ...graph, name: "Renamed" });
      expect((await list())[0]?.changedScripts).toEqual([]);
      const start = { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } };
      await runner.call("PUT", "/api/v1/scripts/scr", { ...graph, nodes: [start] });
      expect((await list())[0]?.changedScripts).toEqual(["Saved"]);
      const again = await runner.call("PUT", `${RULES}/${rule.id}`, {
        rule: input({ scripts: [{ id: "scr", pinned: true }] }),
        password: TEST_PASSWORD,
      });
      expect(again.json<RuleView>().changedScripts).toEqual([]);
    });

    it("the preset turns on with its password, lasts a week at most, and turns off", async () => {
      const turnOn = (hours: number) =>
        runner.call("POST", "/api/v1/auto-signing/everything", {
          vault: "development",
          overrideLimits: false,
          hours,
          password: TEST_PASSWORD,
        });
      expect((await turnOn(24 * 8)).statusCode).toBe(400);
      expect((await turnOn(24)).statusCode).toBe(200);
      await send(pay("0.05", { to: STRANGER }));
      expect(asked).toEqual([]);
      expect((await list())[0]?.signedToday).toBe(1);
      await runner.call("DELETE", `${RULES}/${EVERYTHING.development}`);
      await asks(pay());
      // What it signed still counts when it is turned on again.
      await turnOn(24);
      expect((await list())[0]?.signedToday).toBe(1);
    });

    it("on mainnet it takes the mainnet password, and signs nothing of the other vault", async () => {
      await runner.setUpMainnetVault();
      const turnOn = (password: string) =>
        runner.call("POST", "/api/v1/auto-signing/everything", {
          vault: "mainnet",
          overrideLimits: true,
          hours: 24,
          password,
        });
      expect((await turnOn(TEST_PASSWORD)).statusCode).toBe(401);
      expect((await turnOn(TEST_MAINNET_PASSWORD)).statusCode).toBe(200);
      await asks(pay());
    });
  });

  describe("in a scheduled run", () => {
    async function scheduled(): Promise<void> {
      const grant = await runner.ctx.grants.create(
        {
          family: "evm",
          scriptId: "scr",
          graphHash: "v1",
          walletId: wallet.id,
          walletIndex: wallet.index,
          address: wallet.address,
          chainKey: BASE,
          budgets: [
            {
              token: "native",
              symbol: "ETH",
              decimals: 18,
              perTx: parseEther("0.1"),
              total: parseEther("0.2"),
            },
          ],
          recipients: [STRANGER],
          router: undefined,
        },
        24,
        TEST_PASSWORD,
      );
      runner.ctx.grants.bindRun("run-1", grant.id);
    }

    it("the grant is used first, a rule for the rest, and anything else is refused", async () => {
      await scheduled();
      const rule = await save();
      await send(pay("0.05", { to: STRANGER }));
      expect((await list())[0]?.signedToday).toBe(0);
      const { tx } = await send(pay());
      expect(tx.summary.meta).toMatchObject({ rule: rule.id });
      await expect(send(pay("0.05", { to: TOKEN }))).rejects.toThrow(/not an allowed recipient/);
      expect(asked).toEqual([]);
      expect(chain.sent).toHaveLength(2);
    });

    it("resumes with a rule, all of them or none", async () => {
      const { id } = await save();
      await runner.call("POST", "/api/v1/auto-signing/pause-all");
      expect((await resume([id, "nope"])).statusCode).toBe(409);
      expect((await list())[0]?.state).toBe("paused");
      expect((await resume([id], TEST_PASSWORD, ["nope"])).statusCode).toBe(404);
      expect((await list())[0]?.state).toBe("paused");
      expect((await resume([])).statusCode).toBe(400);
    });
  });
});
