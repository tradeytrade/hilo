import { ChainError } from "@hilo/chain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseEther, type Address } from "viem";
import { FakeChain } from "../testing/fake-chain";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import { digestOf } from "./authorization";
import type { ConfirmationMessage, ConfirmationView } from "./confirmations";
import { STAGES, type Stage, type WalletOfIntent, type WriteIntent } from "./pipeline";
import { RefusedError } from "./tx-chain";
import { evmTx } from "./tx-store";

/** FakeChain: 21,000 gas plus 20 %, at 3 gwei. */
const MAX_FEE = 75_600_000_000_000n;
const OTHER: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";

describe("the pre-flight pipeline", () => {
  let runner: TestRunner;
  let chain: FakeChain;
  let stages: Stage[];
  let wallet: WalletOfIntent;
  /** Confirmations as the editors see them. */
  let asked: ConfirmationView[];
  /** How the "user" answers: approve, decline, or leave the dialog open. */
  let answer: "approve" | "decline" | "wait";
  let password: string | undefined;

  beforeEach(async () => {
    chain = new FakeChain();
    stages = [];
    asked = [];
    answer = "approve";
    password = undefined;
    runner = await startTestRunner({}, { chain: () => chain, pollMs: 5 });
    runner.ctx.pipeline.observe((stage) => stages.push(stage));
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
        const message = JSON.parse(data) as ConfirmationMessage | { type: string };
        if (message.type !== "confirm") {
          return;
        }
        const { request } = message as Extract<ConfirmationMessage, { type: "confirm" }>;
        asked.push(request);
        if (answer === "wait") {
          return;
        }
        void runner.ctx.broker
          .decide(request.id, {
            approve: answer === "approve",
            digest: request.digest,
            password,
          })
          .catch(() => undefined);
      },
    });
  });

  afterEach(async () => {
    await runner.close();
  });

  function transfer(value = parseEther("0.1"), chainKey = "anvil-base-fork"): WriteIntent {
    return {
      purpose: "transfer",
      chainKey,
      wallet,
      to: OTHER,
      data: "0x",
      value,
      spends: [{ token: "native", amount: value }],
      title: "Send",
      lines: [["To", OTHER]],
      describe: (spend) => `${spend.amount.toString()} wei`,
    };
  }

  const utility = { runId: undefined, stepKey: undefined, seq: 0, confirmations: 1 };

  it("runs every stage, in order, and signs exactly once", async () => {
    const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
    const { tx } = await runner.ctx.pipeline.send(transfer(), utility);
    expect(stages).toEqual([...STAGES]);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(chain.calls).toEqual(["simulate", "estimateGas", "broadcast"]);
    expect(tx.state).toBe("confirmed");
    expect(asked).toHaveLength(1);
    expect(asked[0]?.stepUp).toBeUndefined();
  });

  describe("network fees", () => {
    const line = (name: string): string | undefined =>
      asked.at(-1)?.lines.find(([label]) => label === name)?.[1];

    it("shows them in the network's own coin, with more gas to spare on BNB Chain", async () => {
      await runner.ctx.pipeline.send(transfer(1n, "anvil-polygon-fork"), utility);
      expect(line("Network fee (at most)")).toBe("0.0000756 POL");
      await runner.ctx.pipeline.send(transfer(1n, "anvil-bnb-fork"), utility);
      expect(line("Network fee (at most)")).toBe("0.0000882 BNB");
    });

    it("includes the OP Stack's data fee in the dialog, the balance check and the limit", async () => {
      chain.dataFeeWei = parseEther("0.5");
      const { tx } = await runner.ctx.pipeline.send(transfer(1n, "op-sepolia"), utility);
      expect(line("Network fee (at most)")).toBe("0.5000756 ETH");
      expect(tx.fields.dataFee).toBe(parseEther("0.5").toString());
      expect(runner.ctx.limits.spentToday(wallet.address, 11155420, "native")).toBe(
        parseEther("0.5") + MAX_FEE + 1n,
      );
      chain.balance = parseEther("0.4");
      await expect(
        runner.ctx.pipeline.send(transfer(1n, "op-sepolia"), utility),
      ).rejects.toMatchObject({
        stage: "gas",
        message: expect.stringMatching(
          /Main has 0\.4 ETH, but this needs up to 0\.5000756000000+1 ETH/,
        ) as unknown,
      });
    });

    it("asks for the password when fees alone would pass the 24-hour limit", async () => {
      chain.dataFeeWei = parseEther("2.4");
      await runner.ctx.pipeline.send(transfer(1n, "op-sepolia"), utility);
      await runner.ctx.pipeline.send(transfer(1n, "op-sepolia"), utility);
      expect(asked.at(-1)?.stepUp).toBeUndefined();
      answer = "decline";
      await expect(runner.ctx.pipeline.send(transfer(1n, "op-sepolia"), utility)).rejects.toThrow();
      expect(asked.at(-1)?.stepUp).toBe(
        "The network fee (up to 2.4000756 ETH) would go above your limit for 24 hours.",
      );
    });

    it("counts only the difference when a transaction is sped up", async () => {
      chain.autoMine = false;
      const sending = runner.ctx.pipeline.send(transfer(parseEther("1")), utility);
      const [first] = await vi.waitFor(() => {
        const sent = runner.ctx.pipeline.store.list().map(evmTx);
        expect(sent).toHaveLength(1);
        return sent;
      });
      const faster = await runner.ctx.pipeline.replace(first?.id ?? "", "speed-up");
      // 1 ETH is the limit per transaction: the fee must not push it over.
      expect(asked.at(-1)?.stepUp).toBeUndefined();
      const feeOf = ({ fields }: typeof faster): bigint =>
        BigInt(fields.gas) * BigInt(fields.maxFeePerGas);
      expect(runner.ctx.limits.spentToday(wallet.address, 31337, "native")).toBe(
        parseEther("1") + feeOf(faster),
      );
      chain.mine(faster.raw);
      await sending;
    });
  });

  describe("stops at the first failing stage, before anything is signed or sent", () => {
    async function refused(intent: WriteIntent, stage: Stage, message: RegExp): Promise<void> {
      const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
      await expect(runner.ctx.pipeline.send(intent, utility)).rejects.toMatchObject({
        stage,
        message: expect.stringMatching(message) as unknown,
      });
      expect(stages.at(-1)).toBe(stage);
      expect(sign).not.toHaveBeenCalled();
      expect(chain.sent).toEqual([]);
      expect(runner.ctx.pipeline.store.list().map(evmTx)).toEqual([]);
    }

    it("validate: a mainnet without an RPC in .env", async () => {
      await refused(transfer(parseEther("0.1"), "base"), "validate", /^Add BASE_RPC_URL to .env/);
    });

    it("validate: the kill switch", async () => {
      runner.ctx.runs.killSwitch.trip("Stopped by a test");
      await refused(transfer(), "validate", /kill switch is on: Stopped by a test/);
    });

    it("simulate: a revert, with its reason", async () => {
      chain.revert = "STF";
      await refused(transfer(), "simulate", /^Simulation reverted: STF\. Nothing was sent\.$/);
      expect(asked).toEqual([]);
    });

    it("gas: not enough for the amount plus the fee", async () => {
      chain.balance = parseEther("0.1");
      await refused(transfer(), "gas", /Main has 0\.1 ETH, but this needs up to 0\.1000/);
    });

    it("confirm: the user declines", async () => {
      answer = "decline";
      await refused(transfer(), "confirm", /Not approved, so nothing was sent/);
    });

    it("confirm: above the limit, approving without the password is not enough", async () => {
      answer = "wait";
      const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
      const sending = runner.ctx.pipeline.send(transfer(parseEther("2")), utility);
      await vi.waitFor(() => {
        expect(asked).toHaveLength(1);
      });
      const [request] = asked;
      expect(request?.stepUp).toMatch(/above your limit per transaction/);
      const decide = (body: Record<string, unknown>) =>
        runner.call("POST", `/api/v1/confirmations/${request?.id ?? ""}`, body);
      expect((await decide({ approve: true, digest: request?.digest })).statusCode).toBe(401);
      expect(
        (await decide({ approve: true, digest: request?.digest, password: "wrong password!!" }))
          .statusCode,
      ).toBe(401);
      expect(sign).not.toHaveBeenCalled();
      // Still open; the right password goes through.
      const ok = await decide({ approve: true, digest: request?.digest, password: TEST_PASSWORD });
      expect(ok.statusCode).toBe(200);
      await sending;
      expect(sign).toHaveBeenCalledTimes(1);
    });

    it("confirm: an approval for other fields is refused", async () => {
      answer = "wait";
      const sending = runner.ctx.pipeline.send(transfer(), utility);
      await vi.waitFor(() => {
        expect(asked).toHaveLength(1);
      });
      const other = digestOf({
        chainId: 31337,
        from: wallet.address,
        to: OTHER,
        value: parseEther("50"),
        data: "0x",
        gas: 25_200n,
        maxFeePerGas: 3_000_000_000n,
        maxPriorityFeePerGas: 1_000_000_000n,
      });
      const response = await runner.call("POST", `/api/v1/confirmations/${asked[0]?.id ?? ""}`, {
        approve: true,
        digest: other,
      });
      expect(response.statusCode).toBe(409);
      expect(chain.sent).toEqual([]);
      await runner.ctx.broker.decide(asked[0]?.id ?? "", { approve: false });
      await expect(sending).rejects.toMatchObject({ stage: "confirm" });
    });

    it("sign: the kill switch pressed while the dialog was open", async () => {
      answer = "wait";
      const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
      const sending = runner.ctx.pipeline.send(transfer(), utility);
      await vi.waitFor(() => {
        expect(asked).toHaveLength(1);
      });
      runner.ctx.runs.killSwitch.trip();
      await runner.ctx.broker.decide(asked[0]?.id ?? "", {
        approve: true,
        digest: asked[0]?.digest,
      });
      await expect(sending).rejects.toMatchObject({ stage: "sign", code: "killed" });
      expect(sign).not.toHaveBeenCalled();
      expect(chain.sent).toEqual([]);
    });
  });

  it("asks for the password for an unlimited approval or a token without a limit", async () => {
    answer = "decline";
    const token = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const approval = (amount: bigint): WriteIntent => ({
      ...transfer(),
      purpose: "approve",
      to: token,
      value: 0n,
      spends: [],
      approval: { token, amount },
    });
    await expect(runner.ctx.pipeline.send(approval(2n ** 256n - 1n), utility)).rejects.toThrow();
    await expect(runner.ctx.pipeline.send(approval(5n), utility)).rejects.toThrow();
    expect(asked.map((request) => request.stepUp)).toEqual([
      expect.stringMatching(/unlimited/),
      expect.stringMatching(/no spending limit set/),
    ]);
  });

  it("a step that already signed never signs again: it finishes the same transaction", async () => {
    const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
    const step = { runId: "run-1", stepKey: "send", seq: 0, confirmations: 1 };
    const first = await runner.ctx.pipeline.send(transfer(), step);
    const second = await runner.ctx.pipeline.send(transfer(), step);
    expect(second.tx.hash).toBe(first.tx.hash);
    expect(sign).toHaveBeenCalledTimes(1);
    expect(chain.sent).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });

  it("a resumed step that now asks for another transaction is refused, not reported as sent", async () => {
    const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
    const step = { runId: "run-1", stepKey: "send", seq: 0, confirmations: 1 };
    await runner.ctx.pipeline.send(transfer(), step);
    await expect(runner.ctx.pipeline.send(transfer(parseEther("0.2")), step)).rejects.toMatchObject(
      {
        stage: "resume",
        message: expect.stringMatching(/already sent a different transaction/) as unknown,
      },
    );
    expect(sign).toHaveBeenCalledTimes(1);
    expect(chain.sent).toHaveLength(1);
  });

  it("refuses a transaction whose native value is not all counted toward the limits", async () => {
    const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
    const sneaky = { ...transfer(parseEther("0.1")), value: parseEther("3") };
    await expect(runner.ctx.pipeline.send(sneaky, utility)).rejects.toMatchObject({
      stage: "validate",
    });
    expect(asked).toHaveLength(0);
    expect(sign).not.toHaveBeenCalled();
  });

  describe("after signing", () => {
    it("a broadcast nobody answered is not a refusal: it re-sends the same bytes", async () => {
      const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
      chain.failNextBroadcast = new ChainError(
        "The network did not answer while sending the transaction.",
      );
      const { tx } = await runner.ctx.pipeline.send(transfer(), utility);
      expect(sign).toHaveBeenCalledTimes(1);
      expect(tx.state).toBe("confirmed");
      expect(chain.sent).toEqual([tx.raw]);
    });

    it("a refused broadcast fails at once and frees its nonce", async () => {
      chain.failNextBroadcast = new RefusedError(
        "The network refused the transaction (insufficient funds for gas).",
      );
      await expect(runner.ctx.pipeline.send(transfer(), utility)).rejects.toMatchObject({
        stage: "broadcast",
        message: expect.stringMatching(
          /insufficient funds for gas\)\. Nothing was sent\.$/,
        ) as unknown,
      });
      const [refused] = runner.ctx.pipeline.store.list().map(evmTx);
      expect(refused?.state).toBe("refused");
      const { tx } = await runner.ctx.pipeline.send(transfer(), utility);
      expect(tx.nonce).toBe(refused?.nonce);
    });

    it("re-sends only the newest replacement when the node forgets them", async () => {
      chain.autoMine = false;
      const sending = runner.ctx.pipeline.send(transfer(), utility);
      await vi.waitFor(() => {
        expect(chain.sent).toHaveLength(1);
      });
      const [original] = runner.ctx.pipeline.store.list().map(evmTx);
      const faster = await runner.ctx.pipeline.replace(original?.id ?? "", "speed-up");
      chain.forgetPending();
      await vi.waitFor(() => {
        expect(chain.sent).toHaveLength(3);
      });
      expect(chain.sent.slice(1)).toEqual([faster.raw, faster.raw]);
      chain.mine(faster.raw);
      const { tx } = await sending;
      expect(tx.hash).toBe(faster.hash);
      expect(evmTx(runner.ctx.pipeline.store.require(original?.id ?? "")).state).toBe("replaced");
    });
  });

  // Findings of the independent review (docs/reviews/m5-security-review.md).
  describe("review findings", () => {
    const TOKEN: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
    const refusal = (): ChainError =>
      new RefusedError("The network refused the transaction (insufficient funds for gas).");

    it("R2: a refused transaction cannot be sped up or cancelled", async () => {
      chain.failNextBroadcast = refusal();
      await expect(runner.ctx.pipeline.send(transfer(), utility)).rejects.toThrow();
      const [refused] = runner.ctx.pipeline.store.list().map(evmTx);
      expect(await runner.ctx.pipeline.status(refused?.id ?? "")).toBe("refused");
      const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
      for (const kind of ["speed-up", "cancel"] as const) {
        await expect(runner.ctx.pipeline.replace(refused?.id ?? "", kind)).rejects.toThrow(
          /is refused; there is nothing to replace/,
        );
      }
      expect(sign).not.toHaveBeenCalled();
      expect(asked).toHaveLength(1);
    });

    it("R3: sends approved together cannot pass the daily limit with clicks alone", async () => {
      answer = "wait";
      // 1 ETH per transaction and 5 per day (the default): six of 0.9 each pass the first check.
      const sends = Array.from({ length: 6 }, () =>
        runner.ctx.pipeline.send(transfer(parseEther("0.9")), utility).then(
          () => "sent",
          (error: unknown) => error,
        ),
      );
      await vi.waitFor(() => {
        expect(asked).toHaveLength(6);
      });
      expect(asked.every((request) => request.stepUp === undefined)).toBe(true);
      for (const request of asked) {
        await runner.ctx.broker.decide(request.id, { approve: true, digest: request.digest });
      }
      const outcomes = await Promise.all(sends);
      expect(outcomes.filter((outcome) => outcome === "sent")).toHaveLength(5);
      expect(outcomes.find((outcome) => outcome !== "sent")).toMatchObject({
        stage: "limits",
        message: expect.stringMatching(/24 hours.*Run it again/) as unknown,
      });
      expect(chain.sent).toHaveLength(5);
    });

    it("R4: approvals count toward the 24-hour limit; a swap's own approval does not", async () => {
      runner.ctx.limits.set(31337, TOKEN, { perTx: 10n, perDay: 10n });
      const approval = (amount: bigint, forSwap = false): WriteIntent => ({
        ...transfer(),
        purpose: "approve",
        to: TOKEN,
        value: 0n,
        spends: [],
        approval: { token: TOKEN, amount },
        ...(forSwap ? { approvalSpentByNextTx: true as const } : {}),
      });
      const first = await runner.ctx.pipeline.send(approval(6n), utility);
      expect(runner.ctx.pipeline.store.spendsOf(first.tx.id)).toEqual([
        { token: TOKEN.toLowerCase(), amount: 6n },
        { token: "native", amount: MAX_FEE },
      ]);
      const forSwap = await runner.ctx.pipeline.send(approval(4n, true), utility);
      expect(runner.ctx.pipeline.store.spendsOf(forSwap.tx.id)).toEqual([
        { token: "native", amount: MAX_FEE },
      ]);
      answer = "decline";
      await expect(runner.ctx.pipeline.send(approval(6n), utility)).rejects.toThrow();
      expect(asked.at(-1)?.stepUp).toMatch(/above your limit for 24 hours/);
    });

    it("R5: one look at a lagging node does not make a landed transaction 'replaced'", async () => {
      chain.hideReceiptLookups = 2;
      const { tx } = await runner.ctx.pipeline.send(transfer(), utility);
      expect(tx.state).toBe("confirmed");
    });

    it("R6: a re-send refused after a send with no answer keeps the transaction and its spend", async () => {
      chain.autoMine = false;
      chain.failNextBroadcast = new ChainError(
        "The network did not answer while sending the transaction.",
      );
      chain.failBroadcasts.push(
        new RefusedError("The network refused the transaction (nonce too low)."),
      );
      const sending = runner.ctx.pipeline.send(transfer(), utility);
      await vi.waitFor(() => {
        expect(chain.calls.filter((call) => call === "broadcast").length).toBeGreaterThan(2);
      });
      const [tx] = runner.ctx.pipeline.store.list().map(evmTx);
      expect(tx?.state).not.toBe("refused");
      expect(runner.ctx.pipeline.store.spendsOf(tx?.id ?? "")).toHaveLength(2);
      chain.mine(tx?.raw ?? "0x");
      expect((await sending).tx.state).toBe("confirmed");
    });

    it("goes on waiting through a short RPC failure, and still sends what was not sent", async () => {
      // The first send gets no answer, and neither do the next looks at its receipt.
      chain.failNextBroadcast = new ChainError("The network did not answer.");
      chain.failReceipts.push(...Array.from({ length: 3 }, () => new ChainError("RPC down.")));
      const { tx } = await runner.ctx.pipeline.send(transfer(), utility);
      expect(tx.state).toBe("confirmed");
      expect(chain.sent).toEqual([tx.raw]);
      expect(asked).toHaveLength(1);
    });

    it("does not take a used nonce for a replacement while receipts cannot be read", async () => {
      chain.failReceipts.push(...Array.from({ length: 10 }, () => new ChainError("RPC down.")));
      const { tx } = await runner.ctx.pipeline.send(transfer(), utility);
      expect(tx.state).toBe("confirmed");
    });

    it("ends the wait, and says why, when the network takes nothing for a minute", async () => {
      const limit = new ChainError("The network did not confirm that it took it (daily limit).");
      chain.failBroadcasts.push(...Array.from({ length: 10_000 }, () => limit));
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 10_000));
      await expect(runner.ctx.pipeline.send(transfer(), utility)).rejects.toMatchObject({
        message: expect.stringMatching(/daily limit/) as string,
        outcomeUnknown: true,
      });
      clock.mockRestore();
      const [tx] = runner.ctx.pipeline.store.list().map(evmTx);
      expect(tx?.state).toBe("signed");
      expect(runner.ctx.pipeline.store.spendsOf(tx?.id ?? "")).toHaveLength(2);
    });

    it("stops waiting after a minute without the RPC, and says the outcome is unknown", async () => {
      const down = new ChainError("RPC down.");
      chain.failReceipts.push(...Array.from({ length: 10_000 }, () => down));
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 10_000));
      await expect(runner.ctx.pipeline.send(transfer(), utility)).rejects.toMatchObject({
        message: "RPC down.",
        outcomeUnknown: true,
      });
      clock.mockRestore();
      expect(runner.ctx.pipeline.store.list().map(evmTx)[0]?.state).toBe("broadcast");
    });

    it("R12: a step whose first send was refused signs again when resumed", async () => {
      const step = { runId: "run-9", stepKey: "send", seq: 0, confirmations: 1 };
      chain.failNextBroadcast = refusal();
      await expect(runner.ctx.pipeline.send(transfer(), step)).rejects.toThrow();
      const { tx } = await runner.ctx.pipeline.send(transfer(), step);
      expect(tx.state).toBe("confirmed");
      expect(asked).toHaveLength(2);
    });
  });

  it("refuses to sign with an authorization that was forged, reused, or is for other fields", async () => {
    answer = "wait";
    const sending = runner.ctx.pipeline.send(transfer(), utility);
    await vi.waitFor(() => {
      expect(asked).toHaveLength(1);
    });
    const tx = {
      type: "eip1559" as const,
      chainId: 31337,
      nonce: 0,
      to: OTHER,
      value: parseEther("0.1"),
      data: "0x" as const,
      gas: 25_200n,
      maxFeePerGas: 3_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
    };
    const forged = { consume: () => undefined } as never;
    expect(() =>
      runner.ctx.keystore.signTransaction(wallet.index, wallet.address, forged, tx),
    ).toThrow();
    const lookalike = Object.create(
      Object.getPrototypeOf(
        // Any real authorization's prototype; the object itself was never issued.
        (await import("./authorization")).issueAuthorization("x", "confirm"),
      ) as object,
    ) as never;
    expect(() =>
      runner.ctx.keystore.signTransaction(wallet.index, wallet.address, lookalike, tx),
    ).toThrow(/not issued by Hilo/);
    await runner.ctx.broker.decide(asked[0]?.id ?? "", { approve: false });
    await expect(sending).rejects.toThrow();
  });
});
