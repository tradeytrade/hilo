import { ChainClients, SolanaClients } from "@hilo/chain";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keccak256, maxUint256, parseEther, type Address } from "viem";
import { FakeChain } from "../testing/fake-chain";
import {
  TEST_MAINNET_PASSWORD,
  TEST_PASSWORD,
  startTestRunner,
  type TestRunner,
} from "../testing/runner";
import type { ConfirmationMessage, ConfirmationView, Decision } from "./confirmations";
import type * as Lock from "./mainnet-lock";
import type { WriteIntent } from "./pipeline";
import { ViemTxChain } from "./tx-chain";
import { evmTx } from "./tx-store";

/** Opens the lock for these tests only, which send to a fake chain in memory: never to a network. */
const lock = vi.hoisted(() => ({ open: true }));
vi.mock("./mainnet-lock", async (original) => {
  const real = await original<typeof Lock>();
  return {
    ...real,
    mainnetSendingLocked: () => !lock.open,
    assertMaySendOn: (idOrKey: number | string) => {
      if (!lock.open) {
        real.assertMaySendOn(idOrKey);
      }
    },
  };
});

const OTHER: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const TOKEN: Address = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ENV = {
  BASE_RPC_URL: "https://base.provider.example/v2/key",
};
const utility = { runId: undefined, stepKey: undefined, seq: 0, confirmations: 1 };

/** A node of Ethereum mainnet in this process: what it was asked, and its answers. */
async function fakeNode(chainId = 1): Promise<{ url: string; methods: string[]; server: Server }> {
  const methods: string[] = [];
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => (body += chunk.toString()));
    request.on("end", () => {
      const { id, method } = JSON.parse(body) as { id: number; method: string };
      methods.push(method);
      const result =
        method === "eth_chainId"
          ? `0x${chainId.toString(16)}`
          : method === "eth_sendRawTransaction"
            ? `0x${"11".repeat(32)}`
            : null;
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${String(port)}`, methods, server };
}

describe("where a mainnet transaction goes", () => {
  const RAW = "0x02c0";
  const nodes: Server[] = [];
  const node = async (chainId?: number) => {
    const made = await fakeNode(chainId);
    nodes.push(made.server);
    return made;
  };

  beforeEach(() => {
    lock.open = true;
  });
  afterEach(() => {
    nodes.splice(0).forEach((server) => server.close());
  });

  it("goes only to the protected RPC when there is one, and is not sent again at once", async () => {
    const [provider, protect] = [await node(), await node()];
    let now = 1_000_000;
    const chain = new ViemTxChain(
      new ChainClients(
        { ETHEREUM_RPC_URL: provider.url, ETHEREUM_PROTECT_RPC_URL: protect.url },
        () => true,
      ),
      () => now,
    );
    expect(chain.sentThrough("ethereum")).toMatch(/ETHEREUM_PROTECT_RPC_URL, not the public/);
    await chain.broadcast("ethereum", RAW);
    expect(protect.methods).toEqual(["eth_chainId", "eth_sendRawTransaction"]);
    expect(provider.methods).not.toContain("eth_sendRawTransaction");
    // The provider cannot see it, which does not mean it was dropped.
    expect(await chain.known("ethereum", keccak256(RAW))).toBe(true);
    now += 61_000;
    expect(await chain.known("ethereum", keccak256(RAW))).toBe(false);
  });

  it("never falls back to the public mempool when the protected RPC is wrong", async () => {
    const [provider, protect] = [await node(), await node(8453)];
    const chain = new ViemTxChain(
      new ChainClients(
        { ETHEREUM_RPC_URL: provider.url, ETHEREUM_PROTECT_RPC_URL: protect.url },
        () => true,
      ),
    );
    await expect(chain.broadcast("ethereum", RAW)).rejects.toThrow(/serves chain 8453/);
    expect(provider.methods).toEqual([]);
  });

  it("says where it goes otherwise: the public mempool, or a sequencer", () => {
    const chain = new ViemTxChain(new ChainClients({}, () => true));
    for (const [key, name] of [
      ["ethereum", "ETHEREUM"],
      ["polygon", "POLYGON"],
      ["bnb", "BNB"],
    ] as const) {
      expect(chain.sentThrough(key)).toContain(`Set ${name}_PROTECT_RPC_URL in .env`);
    }
    for (const key of ["base", "arbitrum", "optimism"]) {
      expect(chain.sentThrough(key)).toMatch(/sequencer. There is no public mempool/);
    }
    expect(chain.sentThrough("base-sepolia")).toBeUndefined();
    const solana = (env: Record<string, string>) =>
      new SolanaClients(env, () => true).sentThrough("solana");
    expect(solana({})).toMatch(/^Your RPC provider/);
    expect(solana({ SOLANA_PROTECT_RPC_URL: "https://sender.example" })).toMatch(
      /SOLANA_PROTECT_RPC_URL/,
    );
  });
});

describe("sending on mainnet (ADR-0028 §B4)", () => {
  let runner: TestRunner;
  let chain: FakeChain;
  let asked: ConfirmationView[];
  let answer: Partial<Decision>;
  let failures: string[];
  /** Runs when a dialog opens, before it is answered. */
  let whileOpen: () => void;

  beforeEach(async () => {
    lock.open = true;
    chain = new FakeChain();
    asked = [];
    failures = [];
    answer = {};
    whileOpen = () => undefined;
    runner = await startTestRunner(ENV, { chain: () => chain, pollMs: 5 });
    await runner.setUpVault();
    await runner.setUpMainnetVault();
    runner.ctx.hub.add({
      send: (data) => {
        const message = JSON.parse(data) as ConfirmationMessage | { type: string };
        if (message.type !== "confirm") {
          return;
        }
        const { request } = message as Extract<ConfirmationMessage, { type: "confirm" }>;
        asked.push(request);
        whileOpen();
        runner.ctx.broker
          .decide(request.id, { approve: true, digest: request.digest, ...answer })
          .catch((error: unknown) => {
            failures.push(error instanceof Error ? error.message : String(error));
            void runner.ctx.broker.decide(request.id, { approve: false });
          });
      },
    });
  });

  afterEach(async () => {
    await runner.close();
  });

  function wallet(vault: "development" | "mainnet" = "mainnet"): WriteIntent["wallet"] {
    const known = runner.ctx.wallets.inVault(vault).find(({ family }) => family === "evm");
    const { id } = known ?? runner.ctx.wallets.create("Real", "evm", vault);
    const row = runner.ctx.wallets.getEvm(id);
    return { id, index: row.index, address: row.address, label: row.label, vault: row.vault };
  }

  function transfer(value = parseEther("0.001"), change: Partial<WriteIntent> = {}): WriteIntent {
    return {
      purpose: "transfer",
      chainKey: "base",
      wallet: wallet(),
      to: OTHER,
      data: "0x",
      value,
      spends: [{ token: "native", amount: value }],
      title: "Send",
      lines: [["To", OTHER]],
      describe: ({ amount }) => `${amount.toString()} wei`,
      ...change,
    };
  }
  const send = (intent: WriteIntent) => runner.ctx.pipeline.send(intent, utility);

  it("takes one click for a small amount, like a testnet", async () => {
    await send(transfer());
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ chain: "base", title: "Send" });
    expect(asked[0]?.stepUp).toBeUndefined();
    expect(chain.sent).toHaveLength(1);
  });

  it("with No limits, takes a click for any amount and token", async () => {
    runner.ctx.limits.choose("none");
    await send(transfer(parseEther("2")));
    await send(transfer(0n, { to: TOKEN, spends: [{ token: TOKEN, amount: 10n ** 12n }] }));
    expect(asked.map(({ stepUp }) => stepUp)).toEqual([undefined, undefined]);
    expect(chain.sent).toHaveLength(2);
  });

  it("sends nothing once mainnet is turned off, even approved before", async () => {
    const intent = transfer();
    whileOpen = () => {
      runner.ctx.mainnet.set(false);
    };
    await expect(send(intent)).rejects.toThrow(/Mainnet is off/);
    await expect(send(intent)).rejects.toThrow(/^Mainnet is off/);
    expect(asked).toHaveLength(1);
    expect(chain.sent).toHaveLength(0);
  });

  it("keeps its history readable while mainnet is off", async () => {
    await send(transfer());
    runner.ctx.mainnet.set(false);
    const listed = await runner.call("GET", "/api/v1/transactions");
    expect(listed.statusCode).toBe(200);
    expect(listed.body).toContain("https://basescan.org/tx/0x");
    expect(runner.ctx.solana.explorerTx("solana", "sig")).toBe(
      "https://explorer.solana.com/tx/sig",
    );
  });

  it("does not call a transaction replaced until its receipt had time to appear", async () => {
    // Its nonce is used at once, and its receipt is listed only after many looks.
    chain.hideReceiptLookups = 20;
    expect((await send(transfer())).tx.state).toBe("confirmed");
  });

  it("cancels with the gas the network asks for, not a fixed amount", async () => {
    chain.autoMine = false;
    const sending = send(transfer());
    const outcome = expect(sending).rejects.toThrow();
    await vi.waitFor(() => {
      expect(chain.sent).toHaveLength(1);
    });
    vi.spyOn(chain, "estimateGas").mockResolvedValue(100_000n);
    chain.autoMine = true;
    const [tx] = runner.ctx.pipeline.store.list().map(evmTx);
    const cancel = await runner.ctx.pipeline.replace(tx?.id ?? "", "cancel");
    expect(cancel.fields.gas).toBe("120000");
    await outcome;
  });

  it("needs the mainnet password above the small amount, not the development one", async () => {
    const big = transfer(parseEther("0.003"));
    await expect(send(big)).rejects.toThrow(/Not approved/);
    expect(asked.at(-1)?.stepUp).toMatch(/above what Hilo sends on mainnet without your password/);
    answer = { password: TEST_PASSWORD };
    await expect(send(big)).rejects.toThrow(/Not approved/);
    answer = { password: TEST_MAINNET_PASSWORD };
    await send(big);
    expect(chain.sent).toHaveLength(1);
  });

  it("simulates again right before signing, and signs nothing if it would fail now", async () => {
    await send(transfer());
    expect(chain.calls).toEqual(["simulate", "estimateGas", "simulate", "broadcast"]);
    whileOpen = () => {
      chain.revert = "the price moved";
    };
    const sign = vi.spyOn(runner.ctx.vaults.forChain("base"), "signTransaction");
    await expect(send(transfer())).rejects.toThrow(/It would fail now: the price moved/);
    expect(sign).not.toHaveBeenCalled();
  });

  it("refuses an unlimited approval, even with the password", async () => {
    answer = { password: TEST_MAINNET_PASSWORD };
    const approval = { token: TOKEN.toLowerCase(), amount: maxUint256 };
    const intent = transfer(0n, { purpose: "approve", to: TOKEN, spends: [], approval });
    await expect(send(intent)).rejects.toThrow(/does not approve unlimited amounts on mainnet/);
    expect(asked).toHaveLength(0);
  });

  it("refuses a development wallet on mainnet, and a mainnet one on a fork", async () => {
    await expect(send(transfer(1n, { wallet: wallet("development") }))).rejects.toThrow(
      /is a development wallet, and Base needs a mainnet one/,
    );
    await expect(send(transfer(1n, { chainKey: "anvil-base-fork" }))).rejects.toThrow(
      /is a mainnet wallet/,
    );
    expect(asked).toHaveLength(0);
  });

  it("refuses a network without a provider RPC, before asking anything", async () => {
    await expect(send(transfer(1n, { chainKey: "arbitrum" }))).rejects.toThrow(
      /needs ARBITRUM_RPC_URL in .env/,
    );
    expect(chain.calls).toEqual([]);
  });

  it("asks nothing and signs nothing while sending is locked in the code", async () => {
    lock.open = false;
    const sign = vi.spyOn(runner.ctx.vaults.forChain("base"), "signTransaction");
    await expect(send(transfer())).rejects.toThrow(/still locked in this version/);
    expect(asked).toHaveLength(0);
    expect(sign).not.toHaveBeenCalled();
    expect(chain.calls).toEqual([]);
  });

  it("asks for the password on a fork by the fork's own limits", async () => {
    const dev = wallet("development");
    const intent = transfer(parseEther("0.5"), {
      chainKey: "anvil-base-fork",
      wallet: dev,
    });
    await send(intent);
    expect(asked.at(-1)?.stepUp).toBeUndefined();
    expect(chain.calls).toEqual(["simulate", "estimateGas", "broadcast"]);
  });

  it("refuses on Solana too, before asking: the lock, the provider and the vault", async () => {
    const row = runner.ctx.wallets.getSolana(
      runner.ctx.wallets.create("Sol", "solana", "mainnet").id,
    );
    const intent = {
      purpose: "transfer" as const,
      chainKey: "solana" as const,
      wallet: {
        id: row.id,
        index: row.index,
        address: row.address,
        label: row.label,
        vault: row.vault,
      },
      to: row.address,
      instructions: [],
      spends: [],
      title: "Send",
      lines: [],
      describe: () => "",
    };
    const refusal = async (change = {}) =>
      runner.ctx.solanaPipeline
        .send({ ...intent, ...change }, utility)
        .then(() => "sent")
        .catch((error: unknown) => (error as Error).message);
    expect(await refusal()).toMatch(/needs SOLANA_MAINNET_RPC_URL/);
    lock.open = false;
    expect(await refusal()).toMatch(/still locked in this version/);
    expect(await refusal({ chainKey: "solana-fork", to: row.address })).toMatch(
      /is a mainnet wallet/,
    );
    expect(asked).toHaveLength(0);
  });
});
