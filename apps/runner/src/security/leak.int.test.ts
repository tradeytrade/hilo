import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { VAULT_FILE } from "../keystore/keystore";
import { findSecrets, secretsOf, type Secret } from "./secrets";

const RUNNER_DIR = fileURLToPath(new URL("../..", import.meta.url));
const PASSWORD = "process leak password 42";
const ADDRESS = /"address":"(http:\/\/127\.0\.0\.1:\d+)"/;

interface Started {
  readonly child: ChildProcess;
  readonly output: () => string;
  readonly exited: Promise<number | null>;
}

/** The real runner, as `pnpm dev` starts it, with its own data folder. */
function startRunner(dataDir: string): Started {
  let output = "";
  const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: RUNNER_DIR,
    env: {
      ...process.env,
      HILO_DATA_DIR: dataDir,
      HILO_RUNNER_PORT: "0",
      HILO_FORK_RPC_URL: "http://127.0.0.1:9",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
  return { child, output: () => output, exited };
}

async function waitForAddress(runner: Started): Promise<string> {
  const started = Date.now();
  for (;;) {
    const address = ADDRESS.exec(runner.output())?.[1];
    if (address !== undefined) {
      return address;
    }
    if (Date.now() - started > 30_000) {
      throw new Error(`The runner did not start:\n${runner.output()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

describe("the runner process leaks nothing to its console", () => {
  let dataDir: string;
  let runner: Started;
  let base = "";
  let token = "";
  let words: string[] = [];
  let secrets: Secret[] = [];

  const call = async (method: string, path: string, body?: unknown): Promise<Response> =>
    fetch(`${base}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined
        ? {}
        : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "hilo-process-"));
    runner = startRunner(dataDir);
    base = await waitForAddress(runner);
    // Claim a session with the one-time code from the printed link, as the editor does.
    const code = /#code=([0-9a-f]{64})/.exec(runner.output())?.[1] ?? "";
    const claimed = await fetch(`${base}/api/v1/session/claim`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
    token = ((await claimed.json()) as { session: string }).session;
    // Let the runner print the next link before the output is checked.
    await new Promise((resolve) => setTimeout(resolve, 200));

    const response = await call("POST", "/api/v1/keystore/create", { password: PASSWORD });
    const created = (await response.json()) as {
      words: string[];
      status: { backupCheck: number[] };
    };
    words = created.words;
    // A malformed body holding the password: the JSON parser's message must not echo it.
    await call("POST", "/api/v1/keystore/unlock", `{"password": "${PASSWORD}"`);
    await call("POST", "/api/v1/keystore/verify", {
      answers: Object.fromEntries(created.status.backupCheck.map((p) => [String(p), words[p - 1]])),
    });
    await call("POST", "/api/v1/wallets", { label: "Main" });
    await call("GET", "/api/v1/wallets/balances?chain=anvil-base-fork");
    await call("POST", "/api/v1/keystore/reveal", { password: PASSWORD });
    await call("POST", "/api/v1/keystore/lock");
    await call("POST", "/api/v1/keystore/unlock", { password: "wrong password!!" });
    await call("POST", "/api/v1/keystore/unlock", { password: PASSWORD });
    secrets = [
      ...secretsOf(words, PASSWORD, 3),
      { name: "session secret", text: token.split(".")[1] ?? token },
    ];
  }, 120_000);

  afterAll(async () => {
    runner.child.kill();
    // Windows keeps the database locked until the process has really gone.
    await runner.exited;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("prints one-time links only, never the session they became, and nothing secret", () => {
    const output = runner.output();
    expect(words).toHaveLength(24);
    expect(output).toContain("Open Hilo (this link works once): http://127.0.0.1:5173/#code=");
    expect(output).toContain("Link used. For another tab, open: http://127.0.0.1:5173/#code=");
    const codes = [...output.matchAll(/#code=([0-9a-f]{64})/g)].map((match) => match[1] ?? "");
    expect(new Set(codes).size).toBe(2);
    const elsewhere = output
      .split("\n")
      .filter((line) => !line.includes("#code="))
      .join("\n");
    for (const code of codes) {
      expect(elsewhere).not.toContain(code);
    }
    expect(token).toMatch(/^[0-9a-f]{32}\.[0-9a-f]{64}$/);
    expect(output).not.toContain(token.split(".")[1]);
    expect(findSecrets(secrets, output)).toEqual([]);
  });

  it("keeps the data folder free of secrets, except the encrypted vault", () => {
    for (const name of readdirSync(dataDir).filter((file) => file !== VAULT_FILE)) {
      expect(findSecrets(secrets, readFileSync(join(dataDir, name))), name).toEqual([]);
    }
  });

  it("crashes without printing what it held", async () => {
    // A data folder inside a file makes startup fail, and the error's own message quotes that
    // path, which here holds three of the words: the crash output must print the error kind only.
    const file = join(dataDir, "not-a-folder");
    writeFileSync(file, "");
    const secretPath = join(file, words.slice(0, 3).join(" "));
    const crashed = startRunner(secretPath);
    expect(await crashed.exited).toBe(1);
    expect(crashed.output()).toMatch(/Hilo runner stopped: \{"type":"Error"/);
    expect(findSecrets(secrets, crashed.output())).toEqual([]);
    // The control: the same error, printed naively, would have leaked.
    const naive = await import("node:fs")
      .then(({ mkdirSync }) => mkdirSync(secretPath, { recursive: true }))
      .then(
        () => "",
        (error: unknown) => String(error),
      );
    expect(findSecrets(secrets, naive)).toContain("words 1-3");
  }, 60_000);
});
