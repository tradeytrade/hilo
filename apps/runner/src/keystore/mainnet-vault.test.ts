import { copyFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import type { SolanaAddress } from "@hilo/graph";
import { parseEther, type Address } from "viem";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findSecrets, secretsOf } from "../security/secrets";
import {
  startTestRunner,
  TEST_MAINNET_PASSWORD,
  TEST_PASSWORD,
  type TestRunner,
} from "../testing/runner";
import type { Authorization } from "../tx/authorization";
import { MAINNET_LOCKED_MESSAGE } from "../tx/mainnet-lock";
import type { WriteIntent } from "../tx/pipeline";
import { KitSolanaTxChain } from "../tx/solana-tx-chain";
import { ViemTxChain } from "../tx/tx-chain";
import type { WalletRow } from "../wallets/wallet-service";
import { MAINNET_AUTO_LOCK_MS, VAULT_FILES, type KeystoreStatus } from "./keystore";

const MAIN = "/api/v1/keystore/mainnet";
/** The checks under test come before the authorization is even looked at. */
const NO_AUTHORIZATION = { level: "confirm" } as unknown as Authorization;

describe("the mainnet vault", () => {
  let runner: TestRunner;

  afterEach(async () => {
    vi.useRealTimers();
    await runner.close();
  });

  const wallet = async (label: string, vault: string, family = "evm"): Promise<WalletRow> =>
    (await runner.call("POST", "/api/v1/wallets", { label, vault, family })).json<WalletRow>();
  const startOn = async (): Promise<void> => {
    runner = await startTestRunner();
    await runner.turnOnMainnet();
  };
  const state = async (): Promise<string> =>
    (await runner.call("GET", MAIN)).json<KeystoreStatus>().state;

  it("does not exist while mainnet is off, even if its file does", async () => {
    runner = await startTestRunner();
    writeFileSync(join(runner.dir, VAULT_FILES.mainnet), "not even JSON");
    await runner.setUpVault();
    for (const [method, path] of [
      ["GET", ""],
      ["POST", "/create"],
      ["POST", "/restore"],
      ["POST", "/unlock"],
      ["POST", "/reveal"],
      ["POST", "/verify"],
    ] as const) {
      const answer = await runner.call(method, `${MAIN}${path}`, method === "GET" ? undefined : {});
      expect(answer.statusCode).toBe(404);
    }
    expect((await runner.call("GET", "/api/v1/session")).json()).toMatchObject({
      mainnetKeystore: null,
    });
    const refused = await runner.call("POST", "/api/v1/wallets", { label: "M", vault: "mainnet" });
    expect(refused.json<{ error: string }>().error).toMatch(/^Mainnet is off\./);
  });

  it("is turned on and off in Settings, and turning it off locks its vault", async () => {
    runner = await startTestRunner();
    const told: string[] = [];
    runner.ctx.hub.add({ send: (data) => told.push((JSON.parse(data) as { type: string }).type) });
    const session = async () => (await runner.call("GET", "/api/v1/session")).json<object>();
    const turn = (enabled: boolean) => runner.call("PUT", "/api/v1/mainnet", { enabled });
    expect(await session()).toMatchObject({ mainnetEnabled: false, mainnetNoticeSeen: false });
    await runner.setUpMainnetVault();
    expect(await session()).toMatchObject({
      mainnetEnabled: true,
      mainnetNoticeSeen: true,
      mainnetKeystore: { state: "unlocked" },
    });
    expect(told).toContain("mainnet");
    const running = vi.spyOn(runner.ctx.runs, "activeIn").mockReturnValue(1);
    expect((await turn(false)).statusCode).toBe(409);
    running.mockRestore();
    expect((await turn(false)).json()).toEqual({
      mainnetEnabled: false,
      mainnetNoticeSeen: true,
      mainnetKeystore: null,
      mainnetLimits: "careful",
    });
    // On again, also after a restart: it is still locked.
    await turn(true);
    const { dir } = runner;
    expect(await state()).toBe("locked");
    await runner.close({ keep: true });
    runner = await startTestRunner({}, {}, dir);
    expect(await session()).toMatchObject({ mainnetEnabled: true });
  });

  it("has words and a password of its own", async () => {
    await startOn();
    const words = await runner.setUpVault();
    const same = await runner.call("POST", `${MAIN}/create`, { password: TEST_PASSWORD });
    expect(same.statusCode).toBe(409);
    expect(same.json<{ error: string }>().error).toContain("opens your development vault");
    expect(await state()).toBe("none");

    const mainnetWords = await runner.setUpMainnetVault();
    expect(mainnetWords).toHaveLength(24);
    expect(mainnetWords).not.toEqual(words);
    const file = readFileSync(join(runner.dir, VAULT_FILES.mainnet));
    expect(JSON.parse(file.toString())).toMatchObject({ kind: "mainnet" });
    expect(findSecrets(secretsOf(mainnetWords, TEST_MAINNET_PASSWORD, 2), file)).toEqual([]);
    expect((await runner.call("GET", "/api/v1/session")).json()).toMatchObject({
      keystore: { kind: "development", state: "unlocked", autoLockMinutes: 15 },
      mainnetKeystore: {
        kind: "mainnet",
        state: "unlocked",
        backupVerified: true,
        autoLockMinutes: 5,
      },
    });
    // Neither password opens the other vault.
    const wrong = await runner.call("POST", `${MAIN}/unlock`, { password: TEST_PASSWORD });
    expect(wrong.statusCode).toBe(401);
    const other = await runner.call("POST", "/api/v1/keystore/unlock", {
      password: TEST_MAINNET_PASSWORD,
    });
    expect(other.statusCode).toBe(401);
  });

  it("does not let a new development vault take the mainnet password", async () => {
    await startOn();
    await runner.setUpMainnetVault();
    const same = await runner.call("POST", "/api/v1/keystore/create", {
      password: TEST_MAINNET_PASSWORD,
    });
    expect(same.statusCode).toBe(409);
    expect(same.json<{ error: string }>().error).toContain("opens your mainnet vault");
  });

  it("refuses the other vault's file under its name, renamed or edited", async () => {
    await startOn();
    await runner.setUpVault();
    const development = join(runner.dir, VAULT_FILES.development);
    const mainnet = join(runner.dir, VAULT_FILES.mainnet);
    copyFileSync(development, mainnet);
    const renamed = await runner.call("POST", `${MAIN}/unlock`, { password: TEST_PASSWORD });
    expect(renamed.statusCode).toBe(409);
    expect(renamed.json<{ error: string }>().error).toContain(
      "holds the development vault, not the mainnet one",
    );
    // With its kind and checksum rewritten, the encryption still does not accept it.
    const file = JSON.parse(readFileSync(mainnet, "utf8")) as Record<string, unknown>;
    const { checksum: _old, ...rest } = { ...file, kind: "mainnet" } as Record<string, unknown>;
    const { format, version, kind, kdf, cipher, ciphertext, tag } = rest;
    const body = { format, version, kind, kdf, cipher, ciphertext, tag };
    const checksum = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    writeFileSync(mainnet, JSON.stringify({ ...body, checksum }));
    const edited = await runner.call("POST", `${MAIN}/unlock`, { password: TEST_PASSWORD });
    expect(edited.statusCode).toBe(401);
  });

  it("restores from its own words, never from the development ones", async () => {
    await startOn();
    const words = await runner.setUpVault();
    await wallet("Dev", "development");
    const mainnetWords = await runner.setUpMainnetVault();
    const mine = await wallet("Real", "mainnet");
    await runner.call("POST", "/api/v1/keystore/lock");
    renameSync(join(runner.dir, VAULT_FILES.mainnet), join(runner.dir, "aside.json"));

    const restore = (these: string[]) =>
      runner.call("POST", `${MAIN}/restore`, { words: these, password: TEST_MAINNET_PASSWORD });
    const wrong = await restore(words);
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json<{ error: string }>().error).toContain("the words of your other vault");
    expect(await state()).toBe("none");
    expect((await restore(mainnetWords)).statusCode).toBe(200);
    expect(await state()).toBe("unlocked");
    expect((await wallet("Second", "mainnet")).index).toBe(mine.index + 1);
  });

  it("numbers its wallets on its own, and hides them while mainnet is off", async () => {
    await startOn();
    await runner.setUpVault();
    await runner.setUpMainnetVault();
    const dev = await wallet("Dev", "development");
    const real = await wallet("Real", "mainnet");
    const sol = await wallet("Real SOL", "mainnet", "solana");
    expect([dev, real, sol].map(({ vault, index }) => [vault, index])).toEqual([
      ["development", 0],
      ["mainnet", 0],
      ["mainnet", 0],
    ]);
    expect(real.address).not.toBe(dev.address);
    // Off and restarted: nothing of it shows.
    await runner.call("PUT", "/api/v1/mainnet", { enabled: false });
    const { dir } = runner;
    await runner.close({ keep: true });

    runner = await startTestRunner({}, {}, dir);
    const { wallets } = (await runner.call("GET", "/api/v1/wallets")).json<{
      wallets: WalletRow[];
    }>();
    expect(wallets.map(({ label }) => label)).toEqual(["Dev"]);
    expect(() => runner.ctx.wallets.get(real.id)).toThrow(
      "This is a mainnet wallet. Mainnet is off",
    );
  });

  it("locks with the development vault by hand, and on its own after 5 minutes", async () => {
    await startOn();
    await runner.setUpVault();
    await runner.setUpMainnetVault();
    await runner.call("POST", "/api/v1/keystore/lock");
    expect(await state()).toBe("locked");
    expect(runner.ctx.keystore.status().state).toBe("locked");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await runner.ctx.keystore.unlock(TEST_PASSWORD);
    await runner.ctx.vaults.of("mainnet").unlock(TEST_MAINNET_PASSWORD);
    vi.advanceTimersByTime(MAINNET_AUTO_LOCK_MS - 1_000);
    // The editor reads on its own while it is open: that is no reason to stay unlocked.
    await runner.call("GET", "/api/v1/wallets");
    vi.advanceTimersByTime(1_000);
    expect(await state()).toBe("locked");
    expect(runner.ctx.keystore.status().state).toBe("unlocked");
  });

  it("keeps the kill switch on until the mainnet password, once there is a mainnet vault", async () => {
    await startOn();
    await runner.setUpVault();
    await runner.setUpMainnetVault();
    await runner.call("POST", "/api/v1/kill-switch", {});
    const reset = (password: string) =>
      runner.call("POST", "/api/v1/kill-switch/reset", { password });
    expect((await reset(TEST_PASSWORD)).statusCode).toBe(401);
    expect((await reset(TEST_MAINNET_PASSWORD)).statusCode).toBe(200);
  });

  describe("signing", () => {
    const to: Address = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
    const transaction = (chainId: number) => ({
      type: "eip1559" as const,
      chainId,
      nonce: 0,
      to,
      value: 1n,
      gas: 21_000n,
      maxFeePerGas: 1n,
      maxPriorityFeePerGas: 1n,
    });
    const evm = async (): Promise<{ dev: WalletRow; real: WalletRow }> => {
      await startOn();
      await runner.setUpVault();
      await runner.setUpMainnetVault();
      return { dev: await wallet("Dev", "development"), real: await wallet("Real", "mainnet") };
    };

    it("each keystore refuses the networks of the other", async () => {
      const { dev, real } = await evm();
      const { development, mainnet } = runner.ctx.vaults;
      for (const chainId of [1, 8453, 42161, 10, 137, 56, 999_999]) {
        expect(() =>
          development.signTransaction(
            0,
            dev.address as Address,
            NO_AUTHORIZATION,
            transaction(chainId),
          ),
        ).toThrow("the development vault does not sign for this network");
      }
      for (const chainId of [31337, 84532, 11155111]) {
        expect(() =>
          mainnet?.signTransaction(
            0,
            real.address as Address,
            NO_AUTHORIZATION,
            transaction(chainId),
          ),
        ).toThrow("the mainnet vault does not sign for this network");
      }
      const owner = real.address as SolanaAddress;
      const bytes = new Uint8Array();
      expect(() =>
        development.signSolanaTransaction(0, owner, "solana", NO_AUTHORIZATION, bytes),
      ).toThrow("the development vault does not sign for this network");
      expect(() =>
        mainnet?.signSolanaTransaction(0, owner, "solana-fork", NO_AUTHORIZATION, bytes),
      ).toThrow("the mainnet vault does not sign for this network");
    });

    it("nothing signs or is sent on mainnet until the review unlocks it", async () => {
      const { real } = await evm();
      const { mainnet } = runner.ctx.vaults;
      expect(() =>
        mainnet?.signTransaction(0, real.address as Address, NO_AUTHORIZATION, transaction(8453)),
      ).toThrow(MAINNET_LOCKED_MESSAGE);
      expect(() =>
        mainnet?.signSolanaTransaction(
          0,
          real.address as SolanaAddress,
          "solana",
          NO_AUTHORIZATION,
          new Uint8Array(),
        ),
      ).toThrow(MAINNET_LOCKED_MESSAGE);
      // Bytes signed by anyone else do not leave through Hilo either. No client is ever made.
      const reached = vi.fn();
      const network = new Proxy({}, { get: () => reached });
      const viem = new ViemTxChain(network as never);
      const kit = new KitSolanaTxChain(network as never);
      await expect(viem.broadcast("base", "0x00")).rejects.toThrow(MAINNET_LOCKED_MESSAGE);
      await expect(kit.broadcast("solana", "AA==")).rejects.toThrow(MAINNET_LOCKED_MESSAGE);
      await expect(kit.sendBundle("solana", ["AA=="])).rejects.toThrow(MAINNET_LOCKED_MESSAGE);
      expect(reached).not.toHaveBeenCalled();
    });

    it("the pipeline refuses a wallet of the other vault at its first stage", async () => {
      const { real } = await evm();
      const stages: string[] = [];
      runner.ctx.pipeline.observe((stage) => stages.push(stage));
      const intent: WriteIntent = {
        purpose: "transfer",
        chainKey: "base-sepolia",
        wallet: {
          id: real.id,
          index: real.index,
          address: real.address as Address,
          label: real.label,
          vault: real.vault,
        },
        to,
        data: "0x",
        value: parseEther("0.001"),
        spends: [{ token: "native", amount: parseEther("0.001") }],
        title: "Send",
        lines: [],
        describe: () => "0.001 ETH",
      };
      const origin = { runId: undefined, stepKey: undefined, seq: 0, confirmations: 1 };
      await expect(runner.ctx.pipeline.send(intent, origin)).rejects.toThrow(
        "Real is a mainnet wallet, and Base Sepolia needs a development one. Nothing was sent.",
      );
      expect(stages).toEqual(["validate"]);
    });
  });
});
