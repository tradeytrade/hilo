import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { VAULT_FILE } from "../keystore/keystore";
import { findSecrets, secretsOf } from "../security/secrets";
import { TEST_PASSWORD, startTestRunner, type TestRunner } from "../testing/runner";

describe("keystore and wallet routes", () => {
  let runner: TestRunner;
  beforeEach(async () => {
    runner = await startTestRunner();
  });
  afterEach(async () => {
    await runner.close();
  });

  const status = async () =>
    (await runner.call("GET", "/api/v1/keystore")).json<{ state: string }>();

  it("creates a vault, shows the words once, and checks the backup", async () => {
    const created = await runner.call("POST", "/api/v1/keystore/create", {
      password: TEST_PASSWORD,
    });
    const { words, status: after } = created.json<{
      words: string[];
      status: { backupCheck: number[]; backupVerified: boolean };
    }>();
    expect(words).toHaveLength(24);
    expect(after.backupVerified).toBe(false);
    expect((await runner.call("POST", "/api/v1/wallets", { label: "Main" })).statusCode).toBe(428);

    const wrong = Object.fromEntries(after.backupCheck.map((p) => [String(p), "zoo"]));
    const refused = await runner.call("POST", "/api/v1/keystore/verify", { answers: wrong });
    expect(refused.statusCode).toBe(400);
    // Runs of words, not single ones: the message itself may hold BIP-39 words ("try", "again").
    expect(findSecrets(secretsOf(words, TEST_PASSWORD, 1), refused.body)).toEqual([]);

    const right = Object.fromEntries(after.backupCheck.map((p) => [String(p), words[p - 1]]));
    expect(
      (await runner.call("POST", "/api/v1/keystore/verify", { answers: right })).json(),
    ).toMatchObject({
      backupVerified: true,
    });
    // The words are never returned again without the password.
    for (const url of ["/api/v1/keystore", "/api/v1/session", "/api/v1/wallets"]) {
      expect((await runner.call("GET", url)).body).not.toContain(words.slice(0, 3).join(" "));
    }
  });

  it("creates, lists and renames wallets, and keeps them across lock and unlock", async () => {
    await runner.setUpVault();
    const main = (await runner.call("POST", "/api/v1/wallets", { label: "Main" })).json<{
      id: string;
      address: string;
      index: number;
    }>();
    await runner.call("POST", "/api/v1/wallets", { label: "Savings" });
    expect(main.index).toBe(0);
    expect((await runner.call("POST", "/api/v1/wallets", { label: " " })).statusCode).toBe(400);
    await runner.call("PATCH", `/api/v1/wallets/${main.id}`, { label: "Spending" });

    await runner.call("POST", "/api/v1/keystore/lock");
    expect((await status()).state).toBe("locked");
    const listed = (await runner.call("GET", "/api/v1/wallets")).json<{
      wallets: { label: string }[];
    }>();
    expect(listed.wallets.map((wallet) => wallet.label)).toEqual(["Spending", "Savings"]);
    expect((await runner.call("POST", "/api/v1/wallets", { label: "x" })).statusCode).toBe(423);

    const wrong = await runner.call("POST", "/api/v1/keystore/unlock", {
      password: "not it at all",
    });
    expect(wrong.json()).toEqual({ error: "Wrong password." });
    expect(wrong.statusCode).toBe(401);
    await runner.call("POST", "/api/v1/keystore/unlock", { password: TEST_PASSWORD });
    const again = (await runner.call("POST", "/api/v1/wallets", { label: "Third" })).json<{
      index: number;
    }>();
    expect(again.index).toBe(2);
  });

  it("restores a lost vault file from its words, only if they derive the saved wallets", async () => {
    const words = await runner.setUpVault();
    const main = (await runner.call("POST", "/api/v1/wallets", { label: "Main" })).json<{
      address: string;
    }>();
    await runner.call("POST", "/api/v1/keystore/lock");
    rmSync(join(runner.dir, VAULT_FILE));
    expect((await status()).state).toBe("none");

    const create = await runner.call("POST", "/api/v1/keystore/create", {
      password: TEST_PASSWORD,
    });
    expect(create.statusCode).toBe(409);
    expect(create.json()).toEqual({
      error: `Saved wallets belong to a vault that is missing. Put its ${VAULT_FILE} back in the data folder, or restore the vault from its 24 words.`,
    });
    const reversed = await runner.call("POST", "/api/v1/keystore/restore", {
      words: [...words].reverse(),
      password: TEST_PASSWORD,
    });
    expect(reversed.statusCode).toBeGreaterThanOrEqual(400);
    expect(findSecrets(secretsOf(words, TEST_PASSWORD, 1), reversed.body)).toEqual([]);

    const restored = await runner.call("POST", "/api/v1/keystore/restore", {
      words,
      password: "violet canyon lamp 47 drift",
    });
    expect(restored.json()).toMatchObject({ state: "unlocked", backupVerified: true });
    expect(findSecrets(secretsOf(words, TEST_PASSWORD, 1), restored.body)).toEqual([]);
    const listed = (await runner.call("GET", "/api/v1/wallets")).json<{
      wallets: { address: string }[];
    }>();
    expect(listed.wallets.map((wallet) => wallet.address)).toEqual([main.address]);
    expect((await runner.call("POST", "/api/v1/wallets", { label: "Next" })).statusCode).toBe(200);
  });

  it("shows the words again only with the password", async () => {
    const words = await runner.setUpVault();
    const denied = await runner.call("POST", "/api/v1/keystore/reveal", {
      password: "wrong password!",
    });
    expect(denied.statusCode).toBe(401);
    expect(findSecrets(secretsOf(words, TEST_PASSWORD, 1), denied.body)).toEqual([]);
    const shown = await runner.call("POST", "/api/v1/keystore/reveal", { password: TEST_PASSWORD });
    expect(shown.json<{ words: string[] }>().words).toEqual(words);
  });

  it("refuses a vault that does not match the saved wallets", async () => {
    await runner.setUpVault();
    await runner.call("POST", "/api/v1/wallets", { label: "Main" });
    runner.ctx.db.$client
      .prepare("update wallets set address = ? where idx = 0")
      .run("0x000000000000000000000000000000000000dEaD");
    await runner.call("POST", "/api/v1/keystore/lock");
    const unlock = await runner.call("POST", "/api/v1/keystore/unlock", {
      password: TEST_PASSWORD,
    });
    expect(unlock.statusCode).toBe(409);
    expect((await status()).state).toBe("locked");
  });

  it("lists only forks and testnets while mainnet is off", async () => {
    const { chains } = (await runner.call("GET", "/api/v1/chains")).json<{
      chains: { key: string }[];
    }>();
    expect(chains.map((chain) => chain.key)).toEqual([
      "anvil-base-fork",
      "anvil-arbitrum-fork",
      "anvil-optimism-fork",
      "anvil-polygon-fork",
      "anvil-bnb-fork",
      "base-sepolia",
      "arbitrum-sepolia",
      "op-sepolia",
      "polygon-amoy",
      "bnb-testnet",
      "sepolia",
      "solana-fork",
      "solana-devnet",
    ]);
    const mainnet = await runner.call("GET", "/api/v1/wallets/balances?chain=base");
    expect(mainnet.statusCode).toBe(400);
    expect(mainnet.json<{ error: string }>().error).toMatch(/^Mainnet is off/);
    const solana = await runner.call("GET", "/api/v1/wallets/balances?chain=solana");
    expect(solana.statusCode).toBe(400);
    expect(solana.json<{ error: string }>().error).toMatch(/^Mainnet is off/);
  });

  it("validates bodies without echoing them", async () => {
    const response = await runner.call("POST", "/api/v1/keystore/unlock", { password: 123 });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "Invalid request: check password." });
  });
});
