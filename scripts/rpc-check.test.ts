import { describe, expect, it, vi } from "vitest";
import { checkRpcSettings, rpcProblemMessage } from "./rpc-check";

const MAINNET = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const DEVNET = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const BASE = "https://base.invalid/v2/secret-key";
const SOLANA = "https://solana.invalid/?api-key=secret-key";

/** RPCs that answer these results, by URL. */
const answering = (results: Record<string, unknown>) =>
  vi.fn<typeof fetch>((url) =>
    Promise.resolve(Response.json({ jsonrpc: "2.0", id: 1, result: results[url as string] })),
  );

describe("the RPC settings of the integration tests", () => {
  it("passes when each serves its own network", async () => {
    const fetcher = answering({ [BASE]: "0x2105", [SOLANA]: MAINNET });
    const env = { BASE_RPC_URL: BASE, SOLANA_MAINNET_RPC_URL: SOLANA };
    expect(await checkRpcSettings(env, fetcher)).toEqual({ problems: [], warnings: [] });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("names the setting, the network it needs and the one it serves, never the URL", async () => {
    const fetcher = answering({ [BASE]: "0x14a34", [SOLANA]: DEVNET });
    const env = { BASE_RPC_URL: BASE, SOLANA_MAINNET_RPC_URL: SOLANA };
    const { problems } = await checkRpcSettings(env, fetcher);
    expect(problems).toEqual([
      "BASE_RPC_URL points to the wrong network: it must serve Base, but it serves Base Sepolia (chain 84532).",
      "SOLANA_MAINNET_RPC_URL points to the wrong network: it must serve Solana mainnet, but it serves Solana Devnet.",
    ]);
    const message = rpcProblemMessage(problems);
    expect(message).toContain("Secrets and variables > Actions");
    expect(message).not.toContain("secret-key");
  });

  it("refuses a value that is not a URL, without quoting it", async () => {
    const { problems } = await checkRpcSettings({ BASE_RPC_URL: "secret-key" }, answering({}));
    expect(problems).toEqual([
      "BASE_RPC_URL is not a URL. It must be the address of an RPC for Base.",
    ]);
  });

  it("only warns when the RPC does not answer: that proves nothing about its network", async () => {
    const env = { SOLANA_MAINNET_RPC_URL: SOLANA };
    const failing: (typeof fetch)[] = [
      () => Promise.reject(new Error(`cannot reach ${SOLANA}`)),
      () => Promise.resolve(new Response("", { status: 429 })),
      () => Promise.resolve(Response.json({ error: { message: `bad key in ${SOLANA}` } })),
    ];
    for (const fetcher of failing) {
      const { problems, warnings } = await checkRpcSettings(env, fetcher);
      expect(problems).toEqual([]);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toMatch(/^Could not check that SOLANA_MAINNET_RPC_URL serves/);
      expect(warnings[0]).not.toContain("secret-key");
    }
  });

  it("asks nothing for unset settings, or for a network this job does not test", async () => {
    const fetcher = answering({ [BASE]: "0x1" });
    const env = { HILO_FORK_NETWORKS: "polygon", BASE_RPC_URL: BASE, SOLANA_MAINNET_RPC_URL: "" };
    expect(await checkRpcSettings(env, fetcher)).toEqual({ problems: [], warnings: [] });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
