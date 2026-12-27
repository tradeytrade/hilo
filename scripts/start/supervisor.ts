import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";

const COLORS = ["\x1b[36m", "\x1b[35m", "\x1b[33m", "\x1b[32m"] as const;
const RESET = "\x1b[0m";
const GRACE_MS = 5_000;

export interface Spec {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
}

interface Managed {
  readonly name: string;
  readonly child: ChildProcess;
  exited: boolean;
}

/**
 * Starts child processes, prefixes their output with their name, and stops exactly the processes it
 * started (and their descendants), by PID. It never stops anything by image name.
 */
export class Supervisor {
  private readonly managed: Managed[] = [];
  private stopping = false;
  private readonly width: number;

  constructor(
    names: readonly string[],
    private readonly onUnexpectedExit: (name: string, code: number | null) => void,
  ) {
    this.width = Math.max(...names.map((n) => n.length));
  }

  start(spec: Spec): ChildProcess {
    const color = COLORS[this.managed.length % COLORS.length] ?? "";
    const label = `${color}${spec.name.padEnd(this.width)}${RESET} │ `;
    const child = spawn(spec.command, spec.args, {
      cwd: spec.cwd,
      env: spec.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      // Its own process group on POSIX, so the whole tree can be signalled by PID.
      detached: process.platform !== "win32",
    });
    const entry: Managed = { name: spec.name, child, exited: false };
    this.managed.push(entry);
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on("line", (line) => {
        process.stdout.write(`${label}${line}\n`);
      });
    }
    child.on("error", (error) => {
      process.stdout.write(`${label}could not start: ${error.message}\n`);
    });
    child.on("exit", (code) => {
      entry.exited = true;
      if (!this.stopping) {
        this.onUnexpectedExit(spec.name, code);
      }
    });
    return child;
  }

  /** Asks every child to stop, then force-stops whatever is left after a grace period. */
  async stopAll(): Promise<void> {
    this.stopping = true;
    const running = this.managed.filter((m) => !m.exited).reverse();
    for (const m of running) {
      signalTree(m.child, "SIGINT");
    }
    const deadline = Date.now() + GRACE_MS;
    while (running.some((m) => !m.exited) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    for (const m of running.filter((x) => !x.exited)) {
      signalTree(m.child, "SIGKILL");
    }
  }
}

function signalTree(child: ChildProcess, signal: "SIGINT" | "SIGKILL"): void {
  const pid = child.pid;
  if (pid === undefined) {
    return;
  }
  if (process.platform === "win32") {
    // Windows has no process groups or SIGINT for children: end this PID and its descendants.
    // Ctrl+C in the console already reached every child, so this only catches stragglers.
    if (signal === "SIGKILL") {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill();
    }
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    // Already gone.
  }
}
