import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { freePort, stopProcess } from "./local-process";

/**
 * The Surfpool release Hilo is tested with (ADR-0022). Install it into `~/.surfpool/<version>/` or
 * point `SURFPOOL_PATH` at it (README, "Quick start").
 */
export const SURFPOOL_VERSION = "1.10.0";

const EXE = process.platform === "win32" ? "surfpool.exe" : "surfpool";

/**
 * Locates the `surfpool` binary: `SURFPOOL_PATH`, then `PATH`, then `~/.surfpool/<version>/`.
 * Returns `undefined` when it is not installed.
 */
export function findSurfpool(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const explicit = env.SURFPOOL_PATH;
  if (explicit !== undefined && explicit !== "" && existsSync(explicit)) {
    return explicit;
  }
  const dirs = (env.PATH ?? "").split(delimiter).filter((d) => d !== "");
  dirs.push(join(homedir(), ".surfpool", SURFPOOL_VERSION));
  for (const dir of dirs) {
    const candidate = join(dir, EXE);
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/** OpenSSL 3, which Surfpool's Windows build loads but does not ship. */
const OPENSSL_DLLS = ["libssl-3-x64.dll", "libcrypto-3-x64.dll"] as const;

function hasOpenSsl(dir: string): boolean {
  return OPENSSL_DLLS.every((dll) => existsSync(join(dir, dll)));
}

/**
 * The environment to run `binary` with. On Windows, Surfpool needs the OpenSSL 3 DLLs: next to the
 * binary, on PATH, or from Git for Windows (`<Git>/mingw64/bin`), which is added to PATH when
 * found. Throws a readable error when none of those has them. Elsewhere `env` is returned as is.
 */
export function surfpoolEnv(
  binary: string,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  if (platform !== "win32") {
    return env;
  }
  // Windows environment names are case-insensitive; Node keeps the original spelling.
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
  const dirs = (env[pathKey] ?? "").split(delimiter).filter((d) => d !== "");
  if (hasOpenSsl(dirname(binary)) || dirs.some(hasOpenSsl)) {
    return env;
  }
  const gitDirs = [
    ...dirs
      .filter((d) => existsSync(join(d, "git.exe")))
      .map((d) => join(d, "..", "mingw64", "bin")),
    join(env.ProgramFiles ?? "C:\\Program Files", "Git", "mingw64", "bin"),
  ];
  const found = gitDirs.find(hasOpenSsl);
  if (found === undefined) {
    throw new Error(
      `Surfpool needs OpenSSL 3 on Windows (${OPENSSL_DLLS.join(", ")}). Install Git for Windows, ` +
        `or copy those two DLLs next to ${binary}.`,
    );
  }
  return { ...env, [pathKey]: [...dirs, found].join(delimiter) };
}

export interface SurfpoolArgsOptions {
  readonly port: number;
  readonly wsPort: number;
  /** Read-only RPC to fork state from. Omit for an empty offline chain. */
  readonly forkUrl?: string;
}

/**
 * Command-line arguments for a headless Surfpool on 127.0.0.1: no terminal UI, no Studio, no
 * program deployment, no startup airdrop, and an OS-chosen QUIC port so two instances never clash.
 */
export function surfpoolArgs(options: SurfpoolArgsOptions): string[] {
  return [
    "start",
    "--host",
    "127.0.0.1",
    "--port",
    String(options.port),
    "--ws-port",
    String(options.wsPort),
    "--tpu-quic-port",
    "0",
    ...(options.forkUrl === undefined ? ["--offline"] : ["--rpc-url", options.forkUrl]),
    "--no-tui",
    "--no-studio",
    "--no-deploy",
    "--ci",
    "--yes",
    "--airdrop-amount",
    "0",
  ];
}

export interface SurfpoolOptions {
  /** Read-only RPC to fork state from. Omit for an empty offline chain. */
  readonly forkUrl?: string;
  /** How long to wait for it to answer `getHealth`. */
  readonly startupTimeoutMs?: number;
}

export interface SurfpoolInstance {
  readonly rpcUrl: string;
  readonly port: number;
  stop(): Promise<void>;
}

/**
 * Starts a headless Surfpool bound to 127.0.0.1 on free ports, in its own temporary folder (it
 * writes logs where it runs). Always call `stop()` afterwards.
 */
export async function startSurfpool(options: SurfpoolOptions = {}): Promise<SurfpoolInstance> {
  const binary = findSurfpool();
  if (binary === undefined) {
    throw new Error(
      `surfpool was not found. Install Surfpool ${SURFPOOL_VERSION} into ~/.surfpool/${SURFPOOL_VERSION}/ or set SURFPOOL_PATH (README, "Quick start").`,
    );
  }
  const port = await freePort();
  let wsPort = await freePort();
  while (wsPort === port) {
    wsPort = await freePort();
  }
  const cwd = mkdtempSync(join(tmpdir(), "hilo-surfpool-"));
  const args = surfpoolArgs({
    port,
    wsPort,
    ...(options.forkUrl === undefined ? {} : { forkUrl: options.forkUrl }),
  });
  const child = spawn(binary, args, {
    cwd,
    env: surfpoolEnv(binary, process.env),
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let output = "";
  const keep = (chunk: Buffer): void => {
    output = (output + chunk.toString()).slice(-4_000);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const rpcUrl = `http://127.0.0.1:${String(port)}`;
  const stop = async (): Promise<void> => {
    await stopProcess(child);
    rmSync(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  const deadline = Date.now() + (options.startupTimeoutMs ?? 60_000);
  while (!(await healthy(rpcUrl))) {
    if (child.exitCode !== null || Date.now() > deadline) {
      await stop();
      throw new Error(
        child.exitCode === null
          ? `surfpool did not start in time.\n${output}`
          : `surfpool exited early with code ${String(child.exitCode)}.\n${output}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return { rpcUrl, port, stop };
}

async function healthy(rpcUrl: string): Promise<boolean> {
  try {
    const response = await fetch(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
      signal: AbortSignal.timeout(2_000),
    });
    const body = (await response.json()) as { result?: unknown };
    return body.result === "ok";
  } catch {
    return false;
  }
}
