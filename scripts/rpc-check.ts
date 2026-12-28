import { DEVNET_GENESIS_HASH, solanaRpcConfig, supportedChains } from "@hilo/chain";
import { findChain } from "@hilo/graph";

/**
 * Checks, before any integration test runs, that each RPC setting the fork tests copy from serves the
 * network its name says. A wrong one otherwise shows up as many unrelated failures.
 */

type Env = Readonly<Record<string, string | undefined>>;

interface Source {
  readonly envVar: string;
  /** For messages: "Base". */
  readonly name: string;
  readonly method: string;
  /** What the right network answers to `method`. */
  readonly expected: string;
  /** Names another network from its answer. */
  readonly describe: (answer: string) => string;
}

export interface RpcCheck {
  /** Settings that are certainly wrong: no test should run. */
  readonly problems: readonly string[];
  /** Settings that could not be checked. The tests may still pass, so they only warn. */
  readonly warnings: readonly string[];
}

function sources(env: Env): Source[] {
  // A CI job that tests one network does not fail for another one's setting.
  const only = env.HILO_FORK_NETWORKS ?? "";
  const evm = supportedChains()
    .filter(
      ({ key, network }) => network === "mainnet" && (only === "" || only.split(",").includes(key)),
    )
    .map(({ envVar, name, chainId }) => ({
      envVar,
      name,
      method: "eth_chainId",
      expected: `0x${chainId.toString(16)}`,
      describe: (answer: string) => {
        const id = Number(answer);
        const known = findChain(id);
        return known === undefined ? `chain ${String(id)}` : `${known.name} (chain ${String(id)})`;
      },
    }));
  const solana = solanaRpcConfig("solana");
  return solana?.identity.kind !== "genesis"
    ? evm
    : [
        ...evm,
        {
          envVar: solana.envVar,
          name: `${solana.name} mainnet`,
          method: "getGenesisHash",
          expected: solana.identity.hash,
          describe: (answer) =>
            answer === DEVNET_GENESIS_HASH
              ? "Solana Devnet"
              : `another cluster (genesis ${answer})`,
        },
      ];
}

/** The answer, or why there is none. Never the URL or the RPC's own words: they may hold a key. */
async function ask(
  url: string,
  method: string,
  fetcher: typeof fetch,
): Promise<{ readonly answer: string } | { readonly silent: string }> {
  try {
    const response = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: [] }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      return { silent: `it answered HTTP ${String(response.status)}` };
    }
    const { result } = (await response.json()) as { result?: unknown };
    return typeof result === "string" ? { answer: result } : { silent: "it answered an error" };
  } catch {
    return { silent: "it did not answer" };
  }
}

/** Checks every setting that has a value. One without uses a public RPC, or skips its tests. */
export async function checkRpcSettings(env: Env, fetcher: typeof fetch = fetch): Promise<RpcCheck> {
  const problems: string[] = [];
  const warnings: string[] = [];
  await Promise.all(
    sources(env).map(async ({ envVar, name, method, expected, describe }) => {
      const url = env[envVar] ?? "";
      if (url === "") {
        return;
      }
      if (!URL.canParse(url)) {
        problems.push(`${envVar} is not a URL. It must be the address of an RPC for ${name}.`);
        return;
      }
      const reply = await ask(url, method, fetcher);
      if ("silent" in reply) {
        warnings.push(`Could not check that ${envVar} serves ${name}: ${reply.silent}.`);
      } else if (reply.answer.toLowerCase() !== expected.toLowerCase()) {
        problems.push(
          `${envVar} points to the wrong network: it must serve ${name}, but it serves ${describe(reply.answer)}.`,
        );
      }
    }),
  );
  return { problems: problems.sort(), warnings: warnings.sort() };
}

/** The error that stops the run, with where to fix it. */
export function rpcProblemMessage(problems: readonly string[]): string {
  return [
    "No integration test ran, because an RPC setting is wrong:",
    ...problems.map((problem) => `- ${problem}`),
    "Fix it in .env or your shell or, for CI, on GitHub: Settings > Secrets and variables > Actions.",
  ].join("\n");
}
