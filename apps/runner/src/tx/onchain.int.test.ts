import type { ChainClients } from "@hilo/chain";
import { startAnvil, type AnvilInstance } from "@hilo/chain/testing";
import { parseAmount } from "@hilo/graph";
import {
  encodeFunctionData,
  erc20Abi,
  pad,
  parseEther,
  type Address,
  type Hex,
  type PublicClient,
} from "viem";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  answerConfirmations,
  anvilClients,
  anvilRpc,
  deployTestToken,
  ETH,
  giveTokens,
  literal,
  oneActionScript,
  walletLiteral,
  watchRuns,
  type Confirmations,
  type ScriptWallet,
} from "../testing/onchain-harness";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import type { WriteIntent } from "./pipeline";
import { ViemTxChain, type TxChain } from "./tx-chain";
import { evmTx } from "./tx-store";

/** Real transactions on a plain local anvil chain (chain ID 31337), through the whole runner. */
describe("on-chain actions on anvil", () => {
  let anvil: AnvilInstance;
  let client: PublicClient;
  let runner: TestRunner;
  let confirmations: Confirmations;
  let runs: ReturnType<typeof watchRuns>;
  let main: ScriptWallet & { index: number };
  let savings: ScriptWallet;

  beforeAll(async () => {
    anvil = await startAnvil();
    client = anvilClients(anvil.rpcUrl).publicClient;
  });

  afterAll(async () => {
    await anvil.stop();
  });

  async function start(chain?: (chains: ChainClients) => TxChain, dir?: string): Promise<void> {
    runner = await startTestRunner(
      { HILO_FORK_RPC_URL: anvil.rpcUrl },
      { pollMs: 50, ...(chain === undefined ? {} : { chain }) },
      dir,
    );
    confirmations = answerConfirmations(runner);
    runs = watchRuns(runner);
  }

  async function newWallets(): Promise<void> {
    await runner.setUpVault();
    const create = async (label: string) =>
      (await runner.call("POST", "/api/v1/wallets", { label })).json<ScriptWallet>();
    const created = await create("Main");
    main = { ...created, index: runner.ctx.wallets.get(created.id).index };
    savings = await create("Savings");
    await runner.call("POST", `/api/v1/wallets/${main.id}/fund-on-fork`);
  }

  async function run(script: unknown): Promise<{ status: string; message: string | undefined }> {
    const started = await runner.call("POST", "/api/v1/runs", {
      graph: script,
      triggerId: "start",
      mode: "fork",
    });
    expect(started.statusCode).toBe(200);
    return runs.finished(started.json<{ runId: string }>().runId);
  }

  const balance = (address: Address): Promise<bigint> => client.getBalance({ address });
  const nonceOf = (address: Address): Promise<number> =>
    client.getTransactionCount({ address, blockTag: "latest" });

  describe("with a fresh runner", () => {
    beforeEach(async () => {
      await start();
      await newWallets();
    });

    afterEach(async () => {
      await anvilRpc(client, "evm_setAutomine", [true]);
      await runner.close();
    });

    it("transfers ETH between two wallets in a script", async () => {
      const before = await balance(savings.address);
      const result = await run(
        oneActionScript("scr_transfer", "action.transfer", {
          from: walletLiteral(main),
          to: walletLiteral(savings),
          amount: literal({ type: "amount", value: parseAmount("0.25", ETH) }),
        }),
      );
      expect(result).toEqual({ status: "succeeded", message: undefined });
      expect((await balance(savings.address)) - before).toBe(parseEther("0.25"));
      expect(confirmations.asked).toHaveLength(1);
      expect(confirmations.asked[0]?.title).toBe("Send 0.25 ETH");
      expect(confirmations.asked[0]?.stepUp).toBeUndefined();
      const [tx] = runner.ctx.pipeline.store.list().map(evmTx);
      expect(tx?.state).toBe("confirmed");
      expect(runs.events.map((event) => event.type)).toEqual(
        expect.arrayContaining(["tx:submitted", "tx:confirmed"]),
      );
    });

    it("transfers and approves an ERC-20 exactly, and revokes the approval", async () => {
      const token = await deployTestToken(anvil.rpcUrl, "plain", "PLN");
      await giveTokens(anvil.rpcUrl, token.address, main.address, parseEther("100"));
      // Tokens without a limit need the password, which the "user" gives.
      const sent = await run(
        oneActionScript("scr_erc20", "action.transfer", {
          from: walletLiteral(main),
          to: walletLiteral(savings),
          amount: literal({ type: "amount", value: parseAmount("40", token) }),
        }),
      );
      expect(sent.status).toBe("succeeded");
      expect(confirmations.asked[0]?.stepUp).toMatch(/no spending limit set/);
      const read = (fn: "balanceOf", who: Address) =>
        client.readContract({
          address: token.address,
          abi: erc20Abi,
          functionName: fn,
          args: [who],
        });
      expect(await read("balanceOf", savings.address)).toBe(parseEther("40"));

      const approved = await run(
        oneActionScript("scr_approve", "action.approveToken", {
          owner: walletLiteral(main),
          spender: literal({ type: "address", value: savings.address }),
          amount: literal({ type: "amount", value: parseAmount("12.5", token) }),
        }),
      );
      expect(approved.status).toBe("succeeded");
      const allowance = () =>
        client.readContract({
          address: token.address,
          abi: erc20Abi,
          functionName: "allowance",
          args: [main.address, savings.address],
        });
      expect(await allowance()).toBe(parseEther("12.5"));

      const listed = (await runner.call("GET", "/api/v1/approvals?chain=anvil-base-fork")).json<{
        approvals: { token: Address; spender: Address; allowance: string }[];
      }>();
      expect(listed.approvals).toEqual([
        expect.objectContaining({
          token: token.address,
          spender: savings.address,
          allowance: parseEther("12.5").toString(),
        }),
      ]);
      const revoke = await runner.call("POST", "/api/v1/approvals/revoke", {
        walletId: main.id,
        chain: "anvil-base-fork",
        token: token.address,
        spender: savings.address,
      });
      expect(revoke.statusCode).toBe(202);
      await vi.waitFor(async () => {
        expect(await allowance()).toBe(0n);
      });
      expect(confirmations.asked.at(-1)?.title).toBe("Revoke PLN approval");
      const after = (await runner.call("GET", "/api/v1/approvals?chain=anvil-base-fork")).json<{
        approvals: unknown[];
      }>();
      expect(after.approvals).toEqual([]);
    });

    it("sends 10 transactions back to back from one wallet, each with its own nonce", async () => {
      const start = await nonceOf(main.address);
      const before = await balance(savings.address);
      const intent = (n: number): WriteIntent => ({
        purpose: "transfer",
        chainKey: "anvil-base-fork",
        wallet: { ...main, vault: "development" },
        to: savings.address,
        data: "0x",
        value: parseEther("0.01") + BigInt(n),
        spends: [{ token: "native", amount: parseEther("0.01") + BigInt(n) }],
        title: `Send #${String(n)}`,
        lines: [],
        describe: () => "0.01 ETH",
      });
      const utility = { runId: undefined, stepKey: undefined, seq: 0, confirmations: 1 };
      const settled = await Promise.all(
        Array.from({ length: 10 }, (_, n) => runner.ctx.pipeline.send(intent(n), utility)),
      );
      const nonces = settled.map(({ tx }) => tx.nonce).sort((a, b) => a - b);
      expect(nonces).toEqual(Array.from({ length: 10 }, (_, n) => start + n));
      expect(settled.every(({ receipt }) => receipt.status === "success")).toBe(true);
      expect(await nonceOf(main.address)).toBe(start + 10);
      expect((await balance(savings.address)) - before).toBe(parseEther("0.1") + 45n);
    });

    function sendEth(value: bigint): WriteIntent {
      return {
        purpose: "transfer",
        chainKey: "anvil-base-fork",
        wallet: { ...main, vault: "development" },
        to: savings.address,
        data: "0x",
        value,
        spends: [{ token: "native", amount: value }],
        title: "Send slowly",
        lines: [],
        describe: () => "ETH",
      };
    }

    async function pending(value: bigint | WriteIntent): Promise<{
      sending: Promise<unknown>;
      id: string;
      hash: Hex;
    }> {
      await anvilRpc(client, "evm_setAutomine", [false]);
      const sending = runner.ctx.pipeline
        .send(typeof value === "bigint" ? sendEth(value) : value, {
          runId: undefined,
          stepKey: undefined,
          seq: 0,
          confirmations: 1,
        })
        .then(
          (settled) => settled,
          (error: unknown) => error,
        );
      let row: { id: string; hash: Hex } | undefined;
      await vi.waitFor(() => {
        row = runner.ctx.pipeline.store
          .list()
          .map(evmTx)
          .find((tx) => tx.state === "broadcast");
        expect(row).toBeDefined();
      });
      if (row === undefined) {
        throw new Error("unreachable");
      }
      expect(await runner.ctx.pipeline.status(row.id)).toBe("pending");
      return { sending, ...row };
    }

    it("speeds up a pending transaction: same nonce, higher fee, only one lands", async () => {
      const before = await balance(savings.address);
      const { sending, id, hash } = await pending(parseEther("0.3"));
      const replacement = await runner.ctx.pipeline.replace(id, "speed-up");
      expect(replacement.nonce).toBe(evmTx(runner.ctx.pipeline.store.require(id)).nonce);
      expect(BigInt(replacement.fields.maxFeePerGas)).toBeGreaterThan(
        BigInt(evmTx(runner.ctx.pipeline.store.require(id)).fields.maxFeePerGas),
      );
      expect(confirmations.asked.at(-1)?.title).toBe("Speed up: Send slowly");
      await anvilRpc(client, "evm_mine");
      const settled = (await sending) as { tx: { hash: Hex } };
      expect(settled.tx.hash).toBe(replacement.hash);
      expect(settled.tx.hash).not.toBe(hash);
      expect(evmTx(runner.ctx.pipeline.store.require(id)).state).toBe("replaced");
      expect((await balance(savings.address)) - before).toBe(parseEther("0.3"));
    });

    it("cancels a pending transaction with a 0 ETH transfer to itself at the same nonce", async () => {
      const before = await balance(savings.address);
      const { sending, id } = await pending(parseEther("0.4"));
      const cancel = await runner.ctx.pipeline.replace(id, "cancel");
      expect(cancel.to).toBe(main.address);
      expect(cancel.fields.value).toBe("0");
      await anvilRpc(client, "evm_mine");
      const outcome = await sending;
      expect(outcome).toMatchObject({ code: "cancelled" });
      expect(evmTx(runner.ctx.pipeline.store.require(cancel.id)).state).toBe("cancelled");
      expect(evmTx(runner.ctx.pipeline.store.require(id)).state).toBe("replaced");
      expect(await balance(savings.address)).toBe(before);
      // The original can never be mined now: its nonce is used.
      const { hash } = evmTx(runner.ctx.pipeline.store.require(id));
      await anvilRpc(client, "evm_mine");
      await expect(client.getTransactionReceipt({ hash })).rejects.toThrow(/could not be found/);
    });

    it("an underpriced transaction is classified so, and its Speed up lands", async () => {
      const { sending, id } = await pending(parseEther("0.2"));
      // The base fee jumps above what the transaction pays: the next block leaves it out.
      await anvilRpc(client, "anvil_setNextBlockBaseFeePerGas", ["0x174876e800"]);
      await anvilRpc(client, "evm_mine");
      expect(await runner.ctx.pipeline.status(id)).toBe("underpriced");
      const faster = await runner.ctx.pipeline.replace(id, "speed-up");
      await anvilRpc(client, "evm_mine");
      const settled = (await sending) as { tx: { hash: Hex } };
      expect(settled.tx.hash).toBe(faster.hash);
    });

    it("a transaction that can no longer succeed is doomed: Speed up is refused, Cancel lands", async () => {
      const token = await deployTestToken(anvil.rpcUrl, "honeypot", "DMD");
      await giveTokens(anvil.rpcUrl, token.address, main.address, parseEther("10"));
      const { sending, id } = await pending({
        purpose: "transfer",
        chainKey: "anvil-base-fork",
        wallet: { ...main, vault: "development" },
        to: token.address,
        data: encodeFunctionData({
          abi: erc20Abi,
          functionName: "transfer",
          args: [savings.address, parseEther("1")],
        }),
        value: 0n,
        spends: [{ token: token.address, amount: parseEther("1") }],
        title: "Send 1 DMD",
        lines: [],
        describe: () => "DMD",
      });
      // The token now refuses transfers to Savings (its trap, slot 3), before the transfer is mined.
      await anvilRpc(client, "anvil_setStorageAt", [
        token.address,
        "0x3",
        pad(savings.address, { size: 32 }),
      ]);
      expect(await runner.ctx.pipeline.status(id)).toBe("doomed");
      await expect(runner.ctx.pipeline.replace(id, "speed-up")).rejects.toThrow(
        /can no longer succeed .* Cancel it instead/,
      );
      await runner.ctx.pipeline.replace(id, "cancel");
      await anvilRpc(client, "evm_mine");
      expect(await sending).toMatchObject({ code: "cancelled" });
    });

    it("R1: refuses a script that misdescribes a token, before any dialog", async () => {
      const token = await deployTestToken(anvil.rpcUrl, "plain", "PLN");
      await giveTokens(anvil.rpcUrl, token.address, main.address, parseEther("100"));
      const lies = [
        // 10^18 raw would read "1 PLN" with 18 decimals, but "1000000000000 PLN"-worth is signed.
        { ...token, decimals: 6 },
        { ...token, symbol: "USDC" },
        { ...token, chainId: 84532 },
      ];
      for (const [n, lie] of lies.entries()) {
        const result = await run(
          oneActionScript(`scr_lie_${String(n)}`, "action.transfer", {
            from: walletLiteral(main),
            to: walletLiteral(savings),
            amount: literal({
              type: "amount",
              value: { raw: parseEther("1"), decimals: lie.decimals, token: lie },
            }),
          }),
        );
        expect(result.status).toBe("failed");
        expect(result.message).toMatch(/Pick the token again/);
      }
      expect(confirmations.asked).toEqual([]);
      expect(runner.ctx.pipeline.store.list().map(evmTx)).toEqual([]);
    });

    it("refuses to swap where the official Uniswap contracts have no code", async () => {
      const token = await deployTestToken(anvil.rpcUrl, "plain", "NOU");
      const result = await run(
        oneActionScript("scr_no_uniswap", "action.buyToken", {
          wallet: walletLiteral(main),
          token: literal({ type: "token", value: token }),
          amount: literal({ type: "amount", value: parseAmount("0.1", ETH) }),
        }),
      );
      expect(result.status).toBe("failed");
      expect(result.message).toMatch(
        /^Uniswap V3 on Base fork is not what Hilo expects \(no code at .+\), so Hilo will not swap there\.$/,
      );
      expect(confirmations.asked).toEqual([]);
      expect(runner.ctx.pipeline.store.list().map(evmTx)).toEqual([]);
    });

    it("refuses to replace a transaction that already landed", async () => {
      const { sending, id } = await pending(parseEther("0.05"));
      await anvilRpc(client, "evm_mine");
      await sending;
      await expect(runner.ctx.pipeline.replace(id, "cancel")).rejects.toThrow(
        /is confirmed; there is nothing to replace/,
      );
    });
  });

  describe("crash in the middle of a transaction, then resume", () => {
    for (const reached of [false, true]) {
      it(`signs once and sends the same bytes (the node ${reached ? "had" : "never got"} them)`, async () => {
        // The first runner "crashes" inside broadcast: it never returns.
        await start((chains) => {
          const real = new ViemTxChain(chains);
          return Object.assign(Object.create(real) as TxChain, {
            broadcast: async (key: string, raw: Hex): Promise<void> => {
              if (reached) {
                await real.broadcast(key, raw);
              }
              return new Promise<void>(() => undefined);
            },
          });
        });
        await newWallets();
        const before = await balance(savings.address);
        const startNonce = await nonceOf(main.address);
        const script = oneActionScript("scr_crash", "action.transfer", {
          from: walletLiteral(main),
          to: walletLiteral(savings),
          amount: literal({ type: "amount", value: parseAmount("0.5", ETH) }),
        });
        const started = await runner.call("POST", "/api/v1/runs", {
          graph: script,
          triggerId: "start",
          mode: "fork",
        });
        const { runId } = started.json<{ runId: string }>();
        let signed: { hash: Hex; raw: Hex } | undefined;
        await vi.waitFor(() => {
          signed = runner.ctx.pipeline.store.list().map(evmTx)[0];
          expect(signed).toBeDefined();
        });
        const { dir } = runner;
        await runner.close({ keep: true });

        // A new runner on the same data folder: the vault is locked, the run is unfinished.
        await start(undefined, dir);
        await runner.call("POST", "/api/v1/keystore/unlock", { password: TEST_PASSWORD });
        const sign = vi.spyOn(runner.ctx.keystore, "signTransaction");
        const resumed = await runner.call("POST", `/api/v1/runs/${runId}/resume`, {
          graph: script,
          triggerId: "start",
          mode: "fork",
        });
        expect(resumed.statusCode).toBe(200);
        expect(await runs.finished(runId)).toEqual({ status: "succeeded", message: undefined });

        expect(sign).not.toHaveBeenCalled();
        expect(confirmations.asked).toEqual([]);
        const rows = runner.ctx.pipeline.store.list().map(evmTx);
        expect(rows).toHaveLength(1);
        expect(rows[0]?.hash).toBe(signed?.hash);
        expect(rows[0]?.state).toBe("confirmed");
        expect(await nonceOf(main.address)).toBe(startNonce + 1);
        expect((await balance(savings.address)) - before).toBe(parseEther("0.5"));
        await runner.close();
      });
    }
  });
});
