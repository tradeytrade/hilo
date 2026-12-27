import { InMemoryJournal, SystemClock, runGraph, type StepResult } from "@hilo/engine";
import { formatUnits, nativeToken } from "@hilo/graph";
import { DEMO_TEST, DEMO_USDC, createWeeklyDcaWorld, nodeRegistry } from "@hilo/nodes";
import type { FromSimulator, StartRequest, WalletView } from "./protocol";
import { shortAmount } from "../document/short-amount";

const SHOWN_TOKENS = {
  evm: [nativeToken("base-sepolia"), DEMO_USDC, DEMO_TEST],
  solana: [nativeToken("solana-fork")],
} as const;

export function walletViews(world = createWeeklyDcaWorld()): WalletView[] {
  return world.wallets.map(({ id, label, address, family = "evm" }) => ({
    id,
    family,
    label,
    address,
    balances: SHOWN_TOKENS[family]
      .map((token) => world.balance(address, token))
      .filter((amount) => amount.raw > 0n || amount.token.address === "native")
      .map(
        (amount) =>
          `${shortAmount(formatUnits(amount.raw, amount.decimals))} ${amount.token.symbol}`,
      ),
  }));
}

/** Holds each step open for a moment, so a simulation that takes milliseconds can be watched. */
class PacedJournal extends InMemoryJournal {
  readonly #clock = new SystemClock();

  constructor(
    private readonly delayMs: number,
    private readonly signal: AbortSignal,
  ) {
    super();
  }

  override async completeStep(runId: string, key: string, result: StepResult): Promise<void> {
    if (this.delayMs > 0) {
      await this.#clock.sleep(this.delayMs, this.signal).catch(() => undefined);
    }
    await super.completeStep(runId, key, result);
  }
}

/** Runs one simulation in a fresh simulated world, which also plays with the runner's wallets. */
export async function simulate(
  request: StartRequest,
  signal: AbortSignal,
  send: (message: FromSimulator) => void,
): Promise<void> {
  const world = createWeeklyDcaWorld();
  for (const wallet of request.wallets ?? []) {
    world.adoptWallet(wallet);
  }
  const { status } = await runGraph({
    runId: request.runId,
    graph: request.graph,
    registry: nodeRegistry,
    triggerId: request.triggerId,
    mode: "simulation",
    host: world,
    journal: new PacedJournal(request.stepDelayMs, signal),
    signal,
    onEvent: (event) => {
      send({ type: "event", event });
    },
  });
  send({ type: "finished", status, wallets: walletViews(world) });
}
