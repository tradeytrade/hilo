// Milestone 2 demo: simulates the mockup's Weekly investment script and prints its event stream.
import { runGraph, type RunEvent } from "@hilo/engine";
import { formatAmount, nativeToken } from "@hilo/graph";
import { DEMO_TEST, DEMO_USDC, createWeeklyDcaWorld, nodeRegistry, weeklyDca } from "@hilo/nodes";

const titles = new Map(
  weeklyDca.nodes.map((node) => [node.id, nodeRegistry.get(node.type)?.title ?? node.type]),
);

function describe(event: RunEvent): string | undefined {
  const title = "nodeId" in event ? (titles.get(event.nodeId) ?? event.nodeId) : "";
  switch (event.type) {
    case "run:started":
      return `▶ ${weeklyDca.name} (${event.mode})`;
    case "node:start":
      return `  ${title} [${event.stepKey}]`;
    case "node:error":
      return `  ${title} ✗ ${event.error.message}`;
    case "log":
      return `      ${event.message}`;
    case "tx:submitted":
      return `      ${event.summary}`;
    case "tx:confirmed":
      return `      ✓ confirmed ${event.tx.hash.slice(0, 10)}…`;
    case "run:finished":
      return `■ ${event.status}`;
    default:
      return undefined;
  }
}

const world = createWeeklyDcaWorld();
await runGraph({
  runId: "demo",
  graph: weeklyDca,
  registry: nodeRegistry,
  triggerId: "schedule",
  mode: "simulation",
  host: world,
  onEvent: (event) => {
    const line = describe(event);
    if (line !== undefined) {
      process.stdout.write(`${new Date(event.at).toISOString().slice(11, 19)} ${line}\n`);
    }
  },
});

for (const wallet of world.wallets) {
  const balances = [nativeToken("base-sepolia"), DEMO_USDC, DEMO_TEST]
    .map((token) => formatAmount(world.balance(wallet.address, token)))
    .join(" · ");
  process.stdout.write(`${wallet.label.padEnd(8)} ${balances}\n`);
}
