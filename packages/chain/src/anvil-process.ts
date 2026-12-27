import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { forkSource, type ForkConfig } from "./rpc-config";
import { freePort, stopProcess } from "./local-process";

const EXE = process.platform === "win32" ? "anvil.exe" : "anvil";
/**
 * Attempts to start a fork. Public RPCs balance requests across nodes that lag each other, so anvil
 * can learn the newest block from one node and then fail to fetch it from another. Forking a few
 * blocks behind the head would avoid that, but would lose a token deployed in those blocks.
 */
const FORK_ATTEMPTS = 3;

/**
 * Locates the `anvil` binary: `ANVIL_PATH`, then `PATH`, then Foundry's default install dir.
 * Returns `undefined` when Foundry is not installed.
 */
export function findAnvil(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const explicit = env.ANVIL_PATH;
  if (explicit !== undefined && explicit !== "" && existsSync(explicit)) {
    return explicit;
  }
  const dirs = (env.PATH ?? "").split(delimiter).filter((d) => d !== "");
  dirs.push(join(homedir(), ".foundry", "bin"));
  for (const dir of dirs) {
    const candidate = join(dir, EXE);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

export interface AnvilOptions {
  /** Chain ID for the local chain. Defaults to 31337. */
  readonly chainId?: number;
  /** Upstream RPC to fork from (read-only). Omit for a fresh empty chain. */
  readonly forkUrl?: string;
  /** How long to wait for anvil to start listening. */
  readonly startupTimeoutMs?: number;
}

export interface AnvilInstance {
  readonly rpcUrl: string;
  readonly port: number;
  readonly chainId: number;
  stop(): Promise<void>;
}

/**
 * Anvil's arguments for a local chain. A fork retries its upstream patiently: public RPCs limit
 * the rate of requests, and one swap reads many storage slots.
 */
export function anvilArgs(options: {
  readonly port: number;
  readonly chainId: number;
  readonly forkUrl?: string | undefined;
}): string[] {
  const { port, chainId, forkUrl } = options;
  return [
    ...["--host", "127.0.0.1", "--port", String(port), "--chain-id", String(chainId)],
    ...(forkUrl === undefined
      ? []
      : ["--fork-url", forkUrl, "--retries", "10", "--fork-retry-backoff", "500"]),
  ];
}

/** Starts the local fork of a network on a free port, from its set or public RPC. */
export function startFork(
  config: ForkConfig,
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<AnvilInstance> {
  return startAnvil({
    chainId: config.chainId,
    forkUrl: forkSource(config, env),
    startupTimeoutMs: 120_000,
  });
}

/** Starts a local anvil bound to 127.0.0.1 on a free port. Always call `stop()` afterwards. */
export async function startAnvil(options: AnvilOptions = {}): Promise<AnvilInstance> {
  const binary = findAnvil();
  if (binary === undefined) {
    throw new Error(
      "anvil was not found. Install Foundry (https://getfoundry.sh) or set ANVIL_PATH to the anvil binary.",
    );
  }
  const chainId = options.chainId ?? 31337;
  const forking = options.forkUrl !== undefined;
  for (let attempt = 1; ; attempt += 1) {
    const port = await freePort();
    const args = anvilArgs({ port, chainId, forkUrl: options.forkUrl });
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    try {
      await waitForListening(child, options.startupTimeoutMs ?? 30_000);
    } catch (error) {
      // An upstream node that did not know the block yet: try again shortly.
      if (
        forking &&
        attempt < FORK_ATTEMPTS &&
        String(error).includes("failed to create genesis")
      ) {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        continue;
      }
      throw error;
    }
    return instance(child, port, chainId);
  }
}

function instance(child: ChildProcess, port: number, chainId: number): AnvilInstance {
  return {
    rpcUrl: `http://127.0.0.1:${String(port)}`,
    port,
    chainId,
    stop: () => stopProcess(child),
  };
}

function waitForListening(child: ChildProcess, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let output = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`anvil did not start within ${String(timeoutMs)} ms.\n${output}`));
    }, timeoutMs);
    const onData = (chunk: Buffer): void => {
      output += chunk.toString();
      if (output.includes("Listening on")) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`anvil exited early with code ${String(code)}.\n${output}`));
    });
  });
}
