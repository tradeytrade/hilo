import { SimulatedWorld } from "@hilo/engine";
import {
  GraphSchema,
  encodeValue,
  nativeToken,
  parseAmount,
  type Graph,
  type GraphInput,
  type TokenRef,
} from "@hilo/graph";
import { z } from "zod";

// Made-up addresses: these contracts exist only in the simulated world.
export const DEMO_USDC: TokenRef = {
  family: "evm",
  chainId: 84532,
  address: "0x1000000000000000000000000000000000000001",
  symbol: "USDC",
  decimals: 6,
};
export const DEMO_TEST: TokenRef = {
  family: "evm",
  chainId: 84532,
  address: "0x4ed400000000000000000000000000000000e2a1",
  symbol: "TEST",
  decimals: 18,
};

/** Main, Savings and Test wallets, 120 USDC in Main, and a TEST token with a 2 % buy tax. */
export function createWeeklyDcaWorld(): SimulatedWorld {
  const world = new SimulatedWorld({ solanaWallets: ["Main (Solana)", "Savings (Solana)"] });
  world.addToken(DEMO_USDC, "1");
  world.addToken(DEMO_TEST, "0.00406");
  world.setSafety(DEMO_TEST, { buyTaxPct: 2 });
  const [main] = world.wallets;
  if (main !== undefined) {
    world.setBalance(main.address, parseAmount("120", DEMO_USDC));
  }
  return world;
}

const json = z.json();
const literal = (value: Parameters<typeof encodeValue>[0]) => json.parse(encodeValue(value).value);

type NodeInput = GraphInput["nodes"][number];

function node(
  id: string,
  type: string,
  [x, y]: [number, number],
  config: NodeInput["config"] = {},
  literals: NodeInput["literals"] = {},
): NodeInput {
  return { id, type, position: { x, y }, config, literals };
}

/** Wires are written "from.pin>to.pin". */
function wires(list: readonly string[]): GraphInput["edges"] {
  return list.map((wire, i) => {
    const [[fromNode = "", fromPin = ""] = [], [toNode = "", toPin = ""] = []] = wire
      .split(">")
      .map((end) => end.split("."));
    return {
      id: `e${String(i + 1)}`,
      from: { node: fromNode, pin: fromPin },
      to: { node: toNode, pin: toPin },
    };
  });
}

/**
 * The "Weekly investment" script of the mockup: every Monday, buy a token 4 times with 5 USDC if it
 * passes the safety check, then move 0.01 ETH to savings and send a notification.
 */
export const weeklyDca: Graph = GraphSchema.parse({
  schemaVersion: 1,
  id: "scr_weekly_dca",
  name: "Weekly investment",
  settings: { requireConfirmation: true, chainDefault: "base-sepolia" },
  nodes: [
    node("schedule", "trigger.schedule", [0, 0], { cron: "0 9 * * 1", timezone: "UTC" }),
    node("main", "wallet.select", [0, 160], { walletId: "w0" }),
    node("network", "data.chain", [0, 300], { chain: "base-sepolia" }),
    node("savings", "wallet.select", [0, 440], { walletId: "w1" }),
    node("repeat", "flow.repeat", [280, 0], {}, { count: 4 }),
    node(
      "amount",
      "data.amount",
      [280, 240],
      { value: "5" },
      {
        token: literal({ type: "token", value: DEMO_USDC }),
      },
    ),
    node("token", "data.token", [280, 440], { address: DEMO_TEST.address }),
    node("check", "safety.checkToken", [560, 0]),
    node("buy", "action.buyToken", [560, 260], { slippagePct: 3 }),
    node("wait", "flow.delay", [840, 0], {}, { seconds: 30 }),
    node(
      "transfer",
      "action.transfer",
      [840, 160],
      {},
      {
        amount: literal({
          type: "amount",
          value: parseAmount("0.01", nativeToken("base-sepolia")),
        }),
      },
    ),
    node("notify", "output.notify", [840, 440], {}, { message: "Weekly investment done." }),
  ],
  edges: wires([
    "schedule.exec>repeat.exec",
    "repeat.each>check.exec",
    "check.yes>buy.exec",
    "buy.exec>wait.exec",
    "repeat.completed>transfer.exec",
    "transfer.exec>notify.exec",
    "main.wallet>buy.wallet",
    "main.wallet>transfer.from",
    "savings.wallet>transfer.to",
    "network.chain>token.chain",
    "network.chain>buy.chain",
    "network.chain>transfer.chain",
    "amount.amount>buy.amount",
    "token.token>check.token",
    "token.token>buy.token",
  ]),
});
