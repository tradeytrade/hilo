import type { SolanaAddress } from "@hilo/graph";
import { address, createNoopSigner } from "@solana/kit";
import { getTransferSolInstruction } from "@solana-program/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Address } from "viem";
import type { DollarValue } from "../prices/dollars";
import { FakeChain } from "../testing/fake-chain";
import { FakeSolanaChain } from "../testing/fake-solana-chain";
import { TEST_MAINNET_PASSWORD, startTestRunner, type TestRunner } from "../testing/runner";
import type { WalletOfIntent, WriteIntent } from "../tx/pipeline";
import type { RuleView } from "./rule-service";
import { EVERYTHING } from "./rules";

const FRIEND: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
const FRIEND_SOLANA = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
/** Nothing is reached: both chains are fakes. */
const ENV = {
  BASE_RPC_URL: "https://base.provider.example/v2/key",
  ARBITRUM_RPC_URL: "https://arbitrum.provider.example/v2/key",
  SOLANA_MAINNET_RPC_URL: "https://solana.provider.example/v2/key",
};
const HOUR = 3_600_000;
const DOLLAR = 1_000_000n;
const URL = "/api/v1/auto-signing";

describe('the daily cap in dollars of "Auto-approve everything" (ADR-0028 §C2)', () => {
  let runner: TestRunner;
  let chain: FakeChain;
  let solanaChain: FakeSolanaChain;
  let asked: (readonly (readonly string[])[])[];
  /** What the next transactions are worth: a base unit of any coin is one dollar, fees nothing. */
  let price: (amounts: ReadonlyMap<string, bigint>) => DollarValue;

  const start = async (dir?: string): Promise<void> => {
    chain = new FakeChain();
    solanaChain = new FakeSolanaChain();
    solanaChain.blockhash = "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn";
    runner = await startTestRunner(
      ENV,
      {
        chain: () => chain,
        solanaChain,
        pollMs: 5,
        dollars: { valueOf: (_chain, amounts) => Promise.resolve(price(amounts)) },
      },
      dir,
    );
    runner.ctx.hub.add({
      send: (data) => {
        const { type, request } = JSON.parse(data) as {
          type: string;
          request: { id: string; digest: string; lines: string[][] };
        };
        if (type === "confirm") {
          asked.push(request.lines);
          void runner.ctx.broker
            .decide(request.id, { approve: false, digest: request.digest })
            .catch(() => undefined);
        }
      },
    });
    vi.spyOn(runner.ctx.runs, "scriptOf").mockReturnValue({ id: "scr", hash: "v1" });
    // No network runs here: without this, every send waits for the retries of a refused connection.
    vi.spyOn(runner.ctx.chains, "dex").mockRejectedValue(new Error("No exchange."));
  };

  beforeEach(async () => {
    asked = [];
    // Each transfer sends as many wei or lamports as it is worth dollars, times 10^12.
    price = (amounts) => ((amounts.get("native") ?? 0n) / 10n ** 12n) * DOLLAR;
    await start();
    await runner.setUpVault();
    await runner.setUpMainnetVault();
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    await runner.close();
  });

  const turnOn = async (capUsd: string | undefined = "100", hours = 24) => {
    const answer = await runner.call("POST", `${URL}/everything`, {
      vault: "mainnet",
      overrideLimits: true,
      hours,
      password: TEST_MAINNET_PASSWORD,
      ...(capUsd === "none" ? {} : { capUsd }),
    });
    expect(answer.statusCode, answer.body).toBe(200);
  };
  const preset = async (): Promise<RuleView | undefined> =>
    (await runner.call("GET", URL)).json<{ rules: RuleView[] }>().rules[0];

  const newWallet = (label: string): WalletOfIntent => {
    const { id } = runner.ctx.wallets.create(label, "evm", "mainnet");
    const { index, address: at, vault } = runner.ctx.wallets.getEvm(id);
    return { id, index, address: at, label, vault };
  };
  let step = 0;
  const origin = () => ({
    runId: "run-1",
    stepKey: `s${String((step += 1))}`,
    seq: 0,
    confirmations: 1,
  });
  /** Worth `dollars`: the fake fee is far below one of the units priced here. */
  const pay = (wallet: WalletOfIntent, dollars: bigint, chainKey = "base") => {
    const value = dollars * 10n ** 12n;
    const intent: WriteIntent = {
      purpose: "transfer",
      chainKey,
      wallet,
      to: FRIEND,
      data: "0x",
      value,
      spends: [{ token: "native", amount: value }],
      title: "Send",
      lines: [],
      describe: () => "some",
    };
    return runner.ctx.pipeline.send(intent, origin());
  };
  const payExactly = (wallet: WalletOfIntent, dollars: bigint, chainKey?: string) => {
    price = () => dollars * DOLLAR;
    return pay(wallet, dollars, chainKey);
  };

  it("adds up across wallets, networks and both chain families", async () => {
    const [one, two] = [newWallet("One"), newWallet("Two")];
    const made = runner.ctx.wallets.create("Sol", "solana", "mainnet");
    await turnOn();
    await payExactly(one, 40n);
    await payExactly(two, 40n, "arbitrum");
    price = () => 15n * DOLLAR;
    const { index, address: at, label, vault } = runner.ctx.wallets.getSolana(made.id);
    const lamports = 1_000n;
    const solanaPay = () =>
      runner.ctx.solanaPipeline.send(
        {
          purpose: "transfer",
          chainKey: "solana",
          wallet: { id: made.id, index, address: at, label, vault },
          to: FRIEND_SOLANA,
          instructions: [
            getTransferSolInstruction({
              source: createNoopSigner(address(at)),
              destination: address(FRIEND_SOLANA),
              amount: lamports,
            }),
          ],
          spends: [{ token: "native", amount: lamports }],
          title: "Send",
          lines: [],
          describe: () => "some",
        },
        origin(),
      );
    await solanaPay();
    expect(asked).toEqual([]);
    expect((await preset())?.microUsdToday).toBe((95n * DOLLAR).toString());
    await expect(payExactly(one, 6n)).rejects.toThrow(/Not approved/);
    expect(asked[0]).toContainEqual([
      "Auto-signing",
      '"Auto-approve everything" does not allow more than $100 in 24 hours',
    ]);
    // To the exact dollar.
    await payExactly(one, 5n);
    expect(asked).toHaveLength(1);
    await expect(payExactly(two, 1n)).rejects.toThrow(/Not approved/);
  });

  it("values fees too, and everything that leaves", async () => {
    const wallet = newWallet("One");
    await turnOn();
    let seen: ReadonlyMap<string, bigint> = new Map();
    price = (amounts) => {
      seen = amounts;
      return 1n;
    };
    await pay(wallet, 1n);
    // FakeChain's fee: 21,000 gas plus 20 %, at 3 gwei.
    expect(seen).toEqual(new Map([["native", 10n ** 12n + 75_600_000_000_000n]]));
  });

  it("two sends at once cannot both use the last dollars", async () => {
    const [one, two] = [newWallet("One"), newWallet("Two")];
    await turnOn();
    price = () => 60n * DOLLAR;
    const results = await Promise.allSettled([pay(one, 60n), pay(two, 60n, "arbitrum")]);
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(chain.sent).toHaveLength(1);
  });

  it("asks, and says so, for what has no price", async () => {
    const wallet = newWallet("One");
    await turnOn();
    price = () => ({ missing: "ETH" });
    await expect(pay(wallet, 1n)).rejects.toThrow(/Not approved/);
    expect(asked[0]?.at(-1)?.[1]).toMatch(/no dollar price now \(ETH\)/);
    expect(chain.sent).toEqual([]);
  });

  it("is not reset by turning it off and on, renewing or restarting; only by time", async () => {
    const wallet = newWallet("One");
    await turnOn();
    await payExactly(wallet, 90n);
    const full = () => expect(payExactly(wallet, 11n)).rejects.toThrow(/Not approved/);

    await runner.call("DELETE", `${URL}/rules/${EVERYTHING.mainnet}`);
    await turnOn();
    await full();
    await runner.call("POST", `${URL}/rules/${EVERYTHING.mainnet}/renew`, {
      hours: 48,
      password: TEST_MAINNET_PASSWORD,
    });
    await full();
    await runner.close({ keep: true });
    await start(runner.dir);
    const resumed = await runner.call("POST", `${URL}/resume`, {
      vault: "mainnet",
      rules: [EVERYTHING.mainnet],
      password: TEST_MAINNET_PASSWORD,
    });
    expect(resumed.statusCode, resumed.body).toBe(200);
    await full();

    vi.useFakeTimers({ now: Date.now() + 25 * HOUR, toFake: ["Date"] });
    expect((await preset())?.microUsdToday).toBe("0");
    await payExactly(wallet, 11n);
  });

  it("can be removed, and one added later counts what was signed without it", async () => {
    const wallet = newWallet("One");
    await turnOn("none");
    expect((await preset())?.capMicroUsd).toBeUndefined();
    await payExactly(wallet, 500n);
    price = () => ({ missing: "ETH" });
    await pay(wallet, 1n);
    expect(asked).toEqual([]);
    await turnOn("100");
    await expect(payExactly(wallet, 1n)).rejects.toThrow(/Not approved/);
    await turnOn("501");
    await payExactly(wallet, 1n);
  });

  it("refuses a cap that is not an amount, or on test networks", async () => {
    const refused = async (vault: string, capUsd: string, message: RegExp): Promise<void> => {
      const answer = await runner.call("POST", `${URL}/everything`, {
        vault,
        overrideLimits: false,
        hours: 24,
        capUsd,
        password: TEST_MAINNET_PASSWORD,
      });
      expect(answer.statusCode).toBe(400);
      expect(answer.body).toMatch(message);
    };
    for (const cap of ["", "0", "-1", "1e3", "1.234", "lots"]) {
      await refused("mainnet", cap, /Write the cap in dollars/);
    }
    await refused("development", "100", /for mainnet/);
    expect(await preset()).toBeUndefined();
  });
});
