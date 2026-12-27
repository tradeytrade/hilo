// `pnpm start`: the runner, the editor and, optionally, local chains, in one command. Waits until
// each is healthy, then opens the editor already signed in through the runner's one-time link.
// Ctrl+C stops exactly the processes this script started.
import {
  findAnvil,
  findSurfpool,
  surfpoolArgs,
  surfpoolEnv,
  SURFPOOL_VERSION,
} from "@hilo/chain/testing";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { localChain } from "./start/forks";
import { openBrowser } from "./start/open-browser";
import { parseStartArgs, type StartOptions } from "./start/options";
import { Supervisor } from "./start/supervisor";
import { evmReady, httpReady, solanaReady, waitUntil } from "./start/wait";

if (existsSync(".env")) {
  process.loadEnvFile(".env");
}

const ROOT = resolve(import.meta.dirname, "..");
const VITE = join(ROOT, "apps", "editor", "node_modules", "vite", "bin", "vite.js");
const EDITOR_URL = "http://127.0.0.1:5173";

function nonEmpty(value: string | undefined, fallback: string): string {
  return value === undefined || value === "" ? fallback : value;
}

function portOf(url: URL, fallback: number): number {
  return url.port === "" ? fallback : Number(url.port);
}

/** True when something already listens on 127.0.0.1:`port`. */
async function inUse(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => {
      done(false);
    });
  });
}

function fail(message: string): never {
  process.stderr.write(`\n${message}\n`);
  process.exit(1);
}

async function main(options: StartOptions): Promise<void> {
  const runnerPort = Number(nonEmpty(process.env.HILO_RUNNER_PORT, "4317"));
  const evmChains = options.forks.map((name) => localChain(name, process.env));
  const solanaUrl = new URL(
    nonEmpty(process.env.HILO_SOLANA_FORK_RPC_URL, "http://127.0.0.1:8899"),
  );
  if (solanaUrl.hostname !== "127.0.0.1") {
    fail(`Local chains must listen on 127.0.0.1, not ${solanaUrl.hostname} (${solanaUrl.href}).`);
  }
  const solanaPort = portOf(solanaUrl, 8899);

  // Find everything before starting anything, so a missing tool fails fast and cleanly.
  const anvil = evmChains.length === 0 ? undefined : findAnvil();
  if (evmChains.length > 0 && anvil === undefined) {
    fail("anvil was not found. Install Foundry (https://getfoundry.sh) or set ANVIL_PATH.");
  }
  const surfpool = options.solana === undefined ? undefined : findSurfpool();
  if (options.solana !== undefined && surfpool === undefined) {
    fail(
      `surfpool was not found. Install Surfpool ${SURFPOOL_VERSION} into ~/.surfpool/${SURFPOOL_VERSION}/ ` +
        'or set SURFPOOL_PATH (see the README, "Quick start").',
    );
  }
  let surfpoolEnvironment: NodeJS.ProcessEnv | undefined;
  if (surfpool !== undefined) {
    try {
      surfpoolEnvironment = surfpoolEnv(surfpool);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
  }
  const ports: [string, number][] = [
    ["the runner", runnerPort],
    ["the editor", 5173],
    ...evmChains.map(({ config, port }): [string, number] => [`the ${config.name}`, port]),
    ...(options.solana === undefined ? [] : [["the Solana chain", solanaPort] as [string, number]]),
  ];
  for (const [what, port] of ports) {
    if (await inUse(port)) {
      fail(
        `Port ${String(port)}, needed by ${what}, is already in use. Is \`pnpm dev\` or another ` +
          "`pnpm start` running? Stop it first.",
      );
    }
  }

  const scratch = mkdtempSync(join(tmpdir(), "hilo-start-"));
  const linkFile = join(scratch, "link.txt");
  const names = [...options.forks, "solana", "runner", "editor"];
  let shuttingDown = false;
  const shutdown = async (code: number): Promise<never> => {
    if (!shuttingDown) {
      shuttingDown = true;
      process.stdout.write("\nStopping everything pnpm start launched…\n");
      await supervisor.stopAll();
      rmSync(scratch, { recursive: true, force: true });
    }
    process.exit(code);
  };
  const supervisor = new Supervisor(names, (name, code) => {
    process.stderr.write(`\n${name} exited (code ${String(code)}); stopping the rest.\n`);
    void shutdown(1);
  });
  process.on("SIGINT", () => void shutdown(0));
  process.on("SIGTERM", () => void shutdown(0));

  try {
    if (anvil !== undefined) {
      await Promise.all(
        evmChains.map(async ({ config, plain, args, url }) => {
          const child = supervisor.start({
            name: plain ? "plain" : config.fork.network,
            command: anvil,
            args: [...args, "--quiet"],
          });
          await waitUntil(`The ${config.name}`, () => evmReady(url.href), child, 90_000);
        }),
      );
    }
    if (options.solana !== undefined && surfpool !== undefined) {
      const upstream = nonEmpty(
        process.env.SOLANA_MAINNET_RPC_URL,
        "https://api.mainnet-beta.solana.com",
      );
      const child = supervisor.start({
        name: "solana",
        command: surfpool,
        // Surfpool may write files where it runs: keep them out of the repo.
        cwd: scratch,
        ...(surfpoolEnvironment === undefined ? {} : { env: surfpoolEnvironment }),
        args: surfpoolArgs({
          port: solanaPort,
          wsPort: solanaPort + 1,
          ...(options.solana === "fork" ? { forkUrl: upstream } : {}),
        }),
      });
      await waitUntil("The Solana chain", () => solanaReady(solanaUrl.href), child, 60_000);
    }
    const editor = supervisor.start({
      name: "editor",
      command: process.execPath,
      args: [VITE, "--strictPort"],
      cwd: join(ROOT, "apps", "editor"),
    });
    // The bundled runner starts in about a third of the time tsx takes to load the sources, and
    // building it takes half a second (ADR-0027).
    const runnerDir = join(ROOT, "apps", "runner");
    if (
      spawnSync(process.execPath, ["build.mjs"], { cwd: runnerDir, stdio: "inherit" }).status !== 0
    ) {
      throw new Error("The runner did not build: see the errors above.");
    }
    const runner = supervisor.start({
      name: "runner",
      command: process.execPath,
      args: ["--enable-source-maps", "dist/main.js"],
      cwd: runnerDir,
      env: { ...process.env, HILO_LINK_FILE: linkFile, HILO_RUNNER_PORT: String(runnerPort) },
    });
    await waitUntil(
      "The runner",
      async () =>
        (await httpReady(`http://127.0.0.1:${String(runnerPort)}/api/v1/health`)) &&
        existsSync(linkFile),
      runner,
      60_000,
    );
    await waitUntil("The editor", () => httpReady(EDITOR_URL), editor, 60_000);
  } catch (error) {
    process.stderr.write(`\n${error instanceof Error ? error.message : String(error)}\n`);
    await shutdown(1);
  }

  const link = readFileSync(linkFile, "utf8").trim();
  process.stdout.write(
    `\nHilo is ready at ${EDITOR_URL}` +
      evmChains.map(({ describe, url }) => `\n  ${describe}, on ${url.origin}`).join("") +
      (options.solana === undefined ? "" : `\n  Solana chain, on ${solanaUrl.origin}`) +
      "\nPress Ctrl+C to stop everything.\n",
  );
  if (options.open) {
    openBrowser(link);
  } else {
    process.stdout.write(`Open Hilo (this link works once): ${link}\n`);
  }
}

try {
  await main(parseStartArgs(process.argv.slice(2)));
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
