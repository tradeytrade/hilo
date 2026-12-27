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
  HILO_ENABLE_MAINNET: "true",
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
      new ChainClients({
        HILO_ENABLE_MAINNET: "true",
        ETHEREUM_RPC_URL: provider.url,
        ETHEREUM_PROTECT_RPC_URL: protect.url,
      }),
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
      new ChainClients({
        HILO_ENABLE_MAINNET: "true",
        ETHEREUM_RPC_URL: provider.url,
        ETHEREUM_PROTECT_RPC_URL: protect.url,
      }),
    );
    await expect(chain.broadcast("ethereum", RAW)).rejects.toThrow(/serves chain 8453/);
    expect(provider.methods).toEqual([]);
  });

  it("says where it goes otherwise: the public mempool, or a sequencer", () => {
    const chain = new ViemTxChain(new ChainClients({ HILO_ENABLE_MAINNET: "true" }));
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
      new SolanaClients({ HILO_ENABLE_MAINNET: "true", ...env }).sentThrough("solana");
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
  let session: string | undefined;
  let failures: string[];
  /** Runs when a dialog opens, before it is answered. */
  let whileOpen: () => void;

  beforeEach(async () => {
    lock.open = true;
    chain = new FakeChain();
    asked = [];
    failures = [];
    answer = { network: "base" };
    session = "tab-1";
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
          .decide(request.id, { approve: true, digest: request.digest, ...answer }, session)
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

  it("asks a tab for the network's name once, then takes a click for small amounts", async () => {
    answer = {};
    await expect(send(transfer())).rejects.toThrow(/Not approved/);
    expect(failures[0]).toMatch(/Type "base" to approve this tab's first mainnet transaction/);
    answer = { network: "Ethereum" };
    await expect(send(transfer())).rejects.toThrow(/Not approved/);
    answer = { network: " Base " };
    await send(transfer());
    expect(asked.at(-1)).toMatchObject({ typeNetwork: "base", chain: "base" });
    expect(asked.at(-1)?.stepUp).toBeUndefined();
    answer = {};
    await send(transfer());
    expect(chain.sent).toHaveLength(2);
    // Another tab types it for itself.
    session = "tab-2";
    await expect(send(transfer())).rejects.toThrow(/Not approved/);
    session = undefined;
    await expect(send(transfer())).rejects.toThrow(/Not approved/);
    expect(chain.sent).toHaveLength(2);
  });

  it("needs the mainnet password above the small amount, not the development one", async () => {
    const big = transfer(parseEther("0.003"));
    await expect(send(big)).rejects.toThrow(/Not approved/);
    expect(asked.at(-1)?.stepUp).toMatch(/above what Hilo sends on mainnet without your password/);
    answer = { network: "base", password: TEST_PASSWORD };
    await expect(send(big)).rejects.toThrow(/Not approved/);
    answer = { network: "base", password: TEST_MAINNET_PASSWORD };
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

  it("asks for a typed allow above 3 % slippage", async () => {
    await send(transfer(undefined, { slippagePct: 3 }));
    expect(asked.at(-1)?.typeAllow).toBeUndefined();
    await expect(send(transfer(undefined, { slippagePct: 5 }))).rejects.toThrow(/Not approved/);
    expect(failures.at(-1)).toMatch(/^Type "allow" to approve this. 5 % slippage/);
    answer = { allow: "allow" };
    await send(transfer(undefined, { slippagePct: 5 }));
    expect(chain.sent).toHaveLength(2);
  });

  it("refuses an unlimited approval, whatever is typed", async () => {
    answer = { network: "base", password: TEST_MAINNET_PASSWORD };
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

  it("does none of this on a fork: a click is enough", async () => {
    answer = {};
    const dev = wallet("development");
    const intent = transfer(parseEther("0.5"), {
      chainKey: "anvil-base-fork",
      wallet: dev,
      slippagePct: 20,
    });
    await send(intent);
    expect(asked.at(-1)?.typeNetwork).toBeUndefined();
    expect(asked.at(-1)?.typeAllow).toBeUndefined();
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
