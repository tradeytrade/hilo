import {
  DEFAULT_NETWORK,
  GraphSchema,
  STABLECOINS,
  encodeValue,
  nativeToken,
  parseAmount,
  requireNetwork,
  scaledCoins,
  type ChainFamily,
  type ChainKey,
  type Graph,
  type GraphInput,
  type NetworkKey,
  type TokenRef,
  type WalletRef,
} from "@hilo/graph";
import { z } from "zod";

export interface TemplateWallets {
  /** The wallet that pays. */
  readonly main: WalletRef;
  /** Where savings go; the same as `main` when there is only one wallet. */
  readonly savings: WalletRef;
}

export interface Template {
  readonly id: string;
  readonly name: string;
  /** What it does on a network, with that network's coin and stablecoin. */
  readonly describe: (network: NetworkKey) => string;
  /** The family of the wallets it needs. */
  readonly family: ChainFamily;
  /** It swaps, so it needs a chain with an exchange. */
  readonly swaps: boolean;
  /**
   * The script, with the given wallets filled in and a fresh id, for a network of its family
   * (Base or Solana when left out).
   */
  readonly build: (wallets: TemplateWallets, scriptId: string, network?: NetworkKey) => Graph;
}

/** A network as templates see it: its coin, amounts that mean something in it, its stablecoin. */
interface Place {
  readonly chain: ChainKey;
  readonly coin: TokenRef;
  /** A default amount of the coin: coins("0.001") is 1 on Polygon. */
  readonly coins: (amount: number) => string;
  /** Undefined where Hilo knows none: the Token block then asks for an address. */
  readonly stable: TokenRef | undefined;
}

function placeOf(network: NetworkKey): Place {
  const found = requireNetwork(network);
  // The fork where there is one: nothing real is at stake there. The mode decides where it runs.
  const chain = found.fork ?? found.testnet;
  if (chain === undefined) {
    throw new Error(`${found.name} has no fork or testnet for a template.`);
  }
  return {
    chain,
    coin: nativeToken(chain),
    coins: (amount) => scaledCoins(found, amount),
    stable: STABLECOINS[chain],
  };
}

type NodeInput = GraphInput["nodes"][number];

const json = z.json();
const literal = (value: Parameters<typeof encodeValue>[0]): z.infer<typeof json> =>
  json.parse(encodeValue(value).value);
const wallet = (ref: WalletRef): z.infer<typeof json> => literal({ type: "wallet", value: ref });
const coinAmount = (place: Place, amount: number): z.infer<typeof json> =>
  literal({ type: "amount", value: parseAmount(place.coins(amount), place.coin) });
const coin = (place: Place): z.infer<typeof json> => literal({ type: "token", value: place.coin });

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

/** A rectangle around all the blocks, with room for the frame's title. */
function frame(nodes: readonly NodeInput[]): { x: number; y: number; w: number; h: number } {
  const xs = nodes.map((one) => one.position.x);
  const ys = nodes.map((one) => one.position.y);
  const x = Math.min(...xs) - 40;
  const y = Math.min(...ys) - 70;
  return { x, y, w: Math.max(...xs) + 300 - x, h: Math.max(...ys) + 220 - y };
}

function script(
  id: string,
  name: string,
  nodes: readonly NodeInput[],
  edges: readonly string[],
  comment: string,
  { chain }: Place,
): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id,
    name,
    settings: { chainDefault: chain },
    nodes,
    edges: wires(edges),
    // One frame around every block, titled with what to change.
    comments: [{ id: "about", rect: frame(nodes), text: comment, color: "slate" }],
  });
}

const weeklyDca: Template = {
  id: "weekly-dca",
  name: "Weekly DCA",
  family: "evm",
  swaps: true,
  describe: (network) => {
    const {
      coin: { symbol },
      coins,
      stable,
    } = placeOf(network);
    return `Every Monday at 09:00, buy ${stable?.symbol ?? "a token"} with ${coins(0.001)} ${symbol} from Main.`;
  },
  build: ({ main }, id, network = DEFAULT_NETWORK.evm) => {
    const place = placeOf(network);
    return script(
      id,
      "Weekly DCA",
      [
        node("schedule", "trigger.schedule", [0, 0], { cron: "0 9 * * 1", timezone: "UTC" }),
        node("main", "wallet.select", [0, 180], { walletId: main.id }),
        node("token", "data.token", [0, 320], { address: place.stable?.address ?? "" }),
        node(
          "spend",
          "data.amount",
          [0, 460],
          { value: place.coins(0.001) },
          { token: coin(place) },
        ),
        node("buy", "action.buyToken", [340, 0], { slippagePct: 1 }),
        node(
          "notify",
          "output.notify",
          [680, 0],
          {},
          { message: `Weekly DCA: bought ${place.stable?.symbol ?? "your token"}.` },
        ),
      ],
      [
        "schedule.exec>buy.exec",
        "buy.exec>notify.exec",
        "main.wallet>buy.wallet",
        "token.token>buy.token",
        "spend.amount>buy.amount",
      ],
      "Weekly DCA: change the day, the amount or the token, then schedule it (allow swaps)",
      place,
    );
  },
};

const weeklyDcaSolana: Template = {
  id: "weekly-dca-solana",
  name: "Weekly DCA on Solana",
  describe: () => "Every Monday at 09:00, buy USDC with 0.01 SOL from Main, through Jupiter.",
  family: "solana",
  swaps: true,
  build: ({ main }, id, network = DEFAULT_NETWORK.solana) => {
    const place = placeOf(network);
    return script(
      id,
      "Weekly DCA on Solana",
      [
        node("schedule", "trigger.schedule", [0, 0], { cron: "0 9 * * 1", timezone: "UTC" }),
        node("main", "wallet.select", [0, 180], { walletId: main.id }),
        node("token", "data.token", [0, 320], { address: place.stable?.address ?? "" }),
        node(
          "spend",
          "data.amount",
          [0, 460],
          { value: place.coins(0.01) },
          { token: coin(place) },
        ),
        node("buy", "action.buyToken", [340, 0], { slippagePct: 1 }),
        node("notify", "output.notify", [680, 0], {}, { message: "Weekly DCA: bought USDC." }),
      ],
      [
        "schedule.exec>buy.exec",
        "buy.exec>notify.exec",
        "main.wallet>buy.wallet",
        "token.token>buy.token",
        "spend.amount>buy.amount",
      ],
      "Weekly DCA on Solana: change the day, the amount or the token, then schedule it (allow swaps)",
      place,
    );
  },
};

const splitIncome: Template = {
  id: "split-income",
  name: "Split Income",
  family: "evm",
  swaps: false,
  describe: (network) => {
    const {
      coin: { symbol },
      coins,
    } = placeOf(network);
    return `When Main's ${symbol} balance changes and is at least ${coins(0.05)}, send 30 % of it to Savings.`;
  },
  build: ({ main, savings }, id, network = DEFAULT_NETWORK.evm) => {
    const place = placeOf(network);
    return script(
      id,
      "Split Income",
      [
        node(
          "income",
          "trigger.onBalanceChange",
          [0, 0],
          { pollSeconds: 60 },
          {
            wallet: wallet(main),
            token: coin(place),
          },
        ),
        node(
          "enough",
          "data.compare",
          [0, 200],
          { valueType: "amount", operator: "≥" },
          {
            b: coinAmount(place, 0.05),
          },
        ),
        node("check", "flow.branch", [340, 0]),
        node(
          "share",
          "data.math",
          [340, 200],
          { valueType: "amount", operation: "multiply" },
          {
            b: 0.3,
          },
        ),
        node("savings", "wallet.select", [340, 360], { walletId: savings.id }),
        node("move", "action.transfer", [680, 0], {}, { from: wallet(main) }),
        node(
          "notify",
          "output.notify",
          [1020, 0],
          {},
          {
            message: "Split Income: 30 % moved to Savings.",
          },
        ),
      ],
      [
        "income.exec>check.exec",
        "income.balance>enough.a",
        "enough.result>check.condition",
        "check.then>move.exec",
        "income.balance>share.a",
        "share.result>move.amount",
        "savings.wallet>move.to",
        "move.exec>notify.exec",
      ],
      "Split Income: set the share (Math) and the minimum (Compare), then schedule it",
      place,
    );
  },
};

const sweepToSavings: Template = {
  id: "sweep-to-savings",
  name: "Sweep to Savings",
  family: "evm",
  swaps: false,
  describe: (network) => {
    const {
      coin: { symbol },
      coins,
    } = placeOf(network);
    return `Every day at 18:00, move Main's ${symbol} above ${coins(0.01)} (kept for gas) to Savings.`;
  },
  build: ({ main, savings }, id, network = DEFAULT_NETWORK.evm) => {
    const place = placeOf(network);
    return script(
      id,
      "Sweep to Savings",
      [
        node("daily", "trigger.schedule", [0, 0], { cron: "0 18 * * *", timezone: "UTC" }),
        node("main", "wallet.select", [0, 180], { walletId: main.id }),
        node("balance", "wallet.getBalance", [0, 320]),
        node(
          "above",
          "data.compare",
          [340, 200],
          { valueType: "amount", operator: ">" },
          {
            b: coinAmount(place, 0.01),
          },
        ),
        node("check", "flow.branch", [340, 0]),
        node(
          "extra",
          "data.math",
          [340, 360],
          { valueType: "amount", operation: "subtract" },
          {
            b: coinAmount(place, 0.01),
          },
        ),
        node("savings", "wallet.select", [680, 360], { walletId: savings.id }),
        node("sweep", "action.transfer", [680, 0]),
        node("notify", "output.notify", [1020, 0], {}, { message: "Swept to Savings." }),
      ],
      [
        "daily.exec>check.exec",
        "main.wallet>balance.wallet",
        "balance.balance>above.a",
        "above.result>check.condition",
        "check.then>sweep.exec",
        "balance.balance>extra.a",
        "extra.result>sweep.amount",
        "main.wallet>sweep.from",
        "savings.wallet>sweep.to",
        "sweep.exec>notify.exec",
      ],
      "Sweep to Savings: keep the reserve equal in Compare and Math",
      place,
    );
  },
};

const safeBuy: Template = {
  id: "safe-buy",
  name: "Safe Buy with Check",
  family: "evm",
  swaps: true,
  describe: (network) => {
    const {
      coin: { symbol },
      coins,
    } = placeOf(network);
    return `Every hour, check a token on a throwaway fork; buy it with ${coins(0.001)} ${symbol} only if it passes.`;
  },
  build: ({ main }, id, network = DEFAULT_NETWORK.evm) => {
    const place = placeOf(network);
    return script(
      id,
      "Safe Buy with Check",
      [
        node("hourly", "trigger.schedule", [0, 0], { cron: "0 * * * *", timezone: "UTC" }),
        // Left empty on purpose: the block asks for your token until you paste one.
        node("token", "data.token", [0, 180], { address: "" }),
        node("main", "wallet.select", [0, 320], { walletId: main.id }),
        node(
          "spend",
          "data.amount",
          [0, 460],
          { value: place.coins(0.001) },
          { token: coin(place) },
        ),
        node("check", "safety.checkToken", [340, 0], { maxTaxPct: 5 }),
        node("buy", "action.buyToken", [680, 0], { slippagePct: 1 }),
        node("bought", "output.notify", [1020, 0], {}, { message: "Safe Buy: bought." }),
        node(
          "skip",
          "output.notify",
          [680, 260],
          {},
          {
            message: "Safe Buy: the token failed the safety check, nothing was bought.",
          },
        ),
      ],
      [
        "hourly.exec>check.exec",
        "token.token>check.token",
        "check.yes>buy.exec",
        "check.no>skip.exec",
        "buy.exec>bought.exec",
        "main.wallet>buy.wallet",
        "token.token>buy.token",
        "spend.amount>buy.amount",
      ],
      "Safe Buy with Check: paste your token in the Token block",
      place,
    );
  },
};

const createAndLaunch: Template = {
  id: "create-and-launch",
  name: "Create and Launch",
  family: "solana",
  swaps: false,
  describe: () => "Create your own Solana token, then make its supply final.",
  build: ({ main }, id, network = DEFAULT_NETWORK.solana) => {
    const place = placeOf(network);
    return script(
      id,
      "Create and Launch",
      [
        node("start", "trigger.onRun", [0, 0]),
        node("main", "wallet.select", [0, 180], { walletId: main.id }),
        // Both authorities stay until the next block gives them up, where you can see it.
        node(
          "create",
          "token.create",
          [340, 0],
          { revokeMint: false, revokeFreeze: false },
          {
            name: "My Token",
            symbol: "MINE",
            description: "Made with Hilo.",
            supply: 1_000_000,
          },
        ),
        node("revoke", "token.revokeAuthority", [680, 0], { mint: true, freeze: true }),
        node(
          "notify",
          "output.notify",
          [1020, 0],
          {},
          { message: "Create and Launch: your token is ready, and its supply is final." },
        ),
      ],
      [
        "start.exec>create.exec",
        "main.wallet>create.wallet",
        "create.exec>revoke.exec",
        "main.wallet>revoke.wallet",
        "create.token>revoke.token",
        "revoke.exec>notify.exec",
      ],
      "Create and Launch: set the name, symbol, supply and image in Create Token",
      place,
    );
  },
};

const sellAllHoldings: Template = {
  id: "sell-all-holdings",
  name: "Sell All Holdings",
  family: "solana",
  swaps: true,
  describe: () => "Sell every token Main holds for SOL, except USDC, with one confirmation.",
  build: ({ main }, id, network = DEFAULT_NETWORK.solana) => {
    const place = placeOf(network);
    return script(
      id,
      "Sell All Holdings",
      [
        node("start", "trigger.onRun", [0, 0]),
        node("main", "wallet.select", [0, 180], { walletId: main.id }),
        node("keep", "list.tokens", [0, 320], {
          addresses: place.stable === undefined ? [] : [place.stable.address],
        }),
        node("holdings", "list.holdings", [340, 180]),
        node("sell", "action.sellBatch", [680, 0], { percent: 100, slippagePct: 3 }),
        node("notify", "output.notify", [1020, 0]),
      ],
      [
        "start.exec>sell.exec",
        "main.wallet>holdings.wallet",
        "keep.tokens>holdings.except",
        "main.wallet>sell.wallet",
        "holdings.tokens>sell.tokens",
        "sell.exec>notify.exec",
        "sell.summary>notify.message",
      ],
      "Sell All Holdings: list in Token List what you want to keep",
      place,
    );
  },
};

const cleanUpWallets: Template = {
  id: "clean-up-wallets",
  name: "Clean up empty wallets",
  family: "evm",
  swaps: false,
  describe: () =>
    "Remove every wallet that holds nothing on any network. Each can be restored later.",
  build: (_wallets, id, network = DEFAULT_NETWORK.evm) =>
    script(
      id,
      "Clean up empty wallets",
      [
        node("start", "trigger.onRun", [0, 0]),
        node("each", "flow.forEachWallet", [300, 0]),
        node("remove", "wallet.remove", [600, 0]),
        node("done", "output.notify", [600, 260], {}, { message: "Clean-up finished." }),
      ],
      [
        "start.exec>each.exec",
        "each.each>remove.exec",
        "each.wallet>remove.wallet",
        "each.completed>done.exec",
      ],
      "Clean up empty wallets: it checks every wallet; choose some in For Each Wallet to limit it",
      placeOf(network),
    ),
};

export const TEMPLATES: readonly Template[] = [
  weeklyDca,
  weeklyDcaSolana,
  splitIncome,
  sweepToSavings,
  safeBuy,
  createAndLaunch,
  sellAllHoldings,
  cleanUpWallets,
];
