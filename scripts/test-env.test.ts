import { describe, expect, it } from "vitest";
import { applyTestEnv } from "./test-env";

describe("integration tests' .env", () => {
  const text = [
    "# comment",
    "SOLANA_MAINNET_RPC_URL=https://example.invalid/?api-key=x",
    "TELEGRAM_BOT_TOKEN=secret",
    "HILO_DATA_DIR=/real/folder",
  ].join("\n");

  it("takes only the mainnet fork's upstream, and says which names it set", () => {
    const env: Record<string, string | undefined> = {};
    expect(applyTestEnv(text, env)).toEqual(["SOLANA_MAINNET_RPC_URL"]);
    expect(env).toEqual({ SOLANA_MAINNET_RPC_URL: "https://example.invalid/?api-key=x" });
  });

  it("leaves a value the shell or CI set, and ignores an empty one in .env", () => {
    const env: Record<string, string | undefined> = { SOLANA_MAINNET_RPC_URL: "https://ci" };
    expect(applyTestEnv(text, env)).toEqual([]);
    expect(env.SOLANA_MAINNET_RPC_URL).toBe("https://ci");
    // An empty value in the shell counts as unset: CI passes "" while its secret is missing.
    const unset: Record<string, string | undefined> = { SOLANA_MAINNET_RPC_URL: "" };
    expect(applyTestEnv(text, unset)).toEqual(["SOLANA_MAINNET_RPC_URL"]);
    expect(applyTestEnv("SOLANA_MAINNET_RPC_URL=\n", {})).toEqual([]);
  });
});
