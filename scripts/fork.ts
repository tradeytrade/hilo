// Starts the local chains Hilo's fork mode talks to: anvil forking each network named, with a
// non-production chain ID of its own (ADR-0010, ADR-0024). `pnpm fork arbitrum bnb` starts two;
// without a name it is Base. With --plain it starts an empty chain instead (no internet needed).
import { findAnvil } from "@hilo/chain/testing";
import { existsSync } from "node:fs";
import { localChain, parseForkNames, type LocalChain } from "./start/forks";
import { Supervisor } from "./start/supervisor";
import { evmReady, waitUntil } from "./start/wait";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

function fail(error: unknown): never {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}

const words = process.argv.slice(2).filter((word) => word !== "--");
let chains: readonly LocalChain[] = [];
try {
  const names = parseForkNames(words.map((word) => (word === "--plain" ? "plain" : word)));
  chains = (names.length === 0 ? ["base"] : names).map((name) => localChain(name, process.env));
} catch (error) {
  fail(error);
}
const anvil = findAnvil();
if (anvil === undefined) {
  fail("anvil was not found. Install Foundry (https://getfoundry.sh) or set ANVIL_PATH.");
}

const nameOf = ({ plain, config }: LocalChain): string => (plain ? "plain" : config.fork.network);
const supervisor = new Supervisor(chains.map(nameOf), (name, code) => {
  console.error(`${name} exited (code ${String(code)}); stopping the rest.`);
  void supervisor.stopAll().then(() => process.exit(1));
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => void supervisor.stopAll().then(() => process.exit(0)));
}
try {
  await Promise.all(
    chains.map(async (chain) => {
      const child = supervisor.start({
        name: nameOf(chain),
        command: anvil,
        args: [...chain.args, "--quiet"],
      });
      await waitUntil(chain.config.name, () => evmReady(chain.url.href), child, 90_000);
      console.warn(`✓ ${chain.describe}, on ${chain.url.origin}`);
    }),
  );
  console.warn("Press Ctrl+C to stop.");
} catch (error) {
  await supervisor.stopAll();
  fail(error);
}
