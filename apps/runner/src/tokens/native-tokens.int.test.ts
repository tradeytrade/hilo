import { findSurfpool } from "@hilo/chain/testing";
import { parseAmount, type SolanaAddress, type TokenRef } from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { literal } from "../testing/onchain-harness";
import {
  FORK_URL,
  solanaScript,
  solanaWallet,
  solanaWalletLiteral,
} from "../testing/solana-harness";
import { solanaSuite } from "../testing/solana-suite";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** Native tokens, end to end (ADR-0023 §1): what is revoked is refused by the chain itself. */
function nativeTokens(forkUrl?: string) {
  const suite = solanaSuite(forkUrl);
  const { state, run, output, balance, line, logs } = suite;
  const create = async (config: Record<string, unknown> = {}, literals = {}): Promise<TokenRef> => {
    const script = solanaScript(
      "scr_create",
      "token.create",
      {
        wallet: solanaWalletLiteral(state.main),
        name: "Hilo Gold",
        symbol: "GOLD",
        supply: 1_000_000,
        ...literals,
      },
      config,
    );
    expect(await run(script)).toEqual({ status: "succeeded", message: undefined });
    return output("act", "token") as TokenRef;
  };
  const mintTo = (token: TokenRef, amount: string, to?: SolanaAddress) =>
    run(
      solanaScript("scr_mint", "token.mintTo", {
        wallet: solanaWalletLiteral(state.main),
        amount: literal({ type: "amount", value: parseAmount(amount, token) }),
        ...(to === undefined ? {} : { to }),
      }),
    );
  const revoke = (token: TokenRef, config: Record<string, unknown> = {}) =>
    run(
      solanaScript(
        "scr_revoke",
        "token.revokeAuthority",
        {
          wallet: solanaWalletLiteral(state.main),
          token: literal({ type: "token", value: token }),
        },
        config,
      ),
    );
  const info = (token: TokenRef) =>
    state.runner.ctx.solana.mintInfo("solana-fork", token.address as SolanaAddress);
  return { ...suite, create, mintTo, revoke, info, state, balance, line, logs };
}

describe.skipIf(findSurfpool() === undefined)("native tokens on a local Solana", () => {
  const { state, create, mintTo, revoke, info, balance, line, logs, run } = nativeTokens();

  it("creates a Token-2022 token with its supply and a local metadata file", async () => {
    const { ctx, call } = state.runner;
    const upload = await call("POST", "/api/v1/metadata/images", { data: PNG.toString("base64") });
    const { image } = upload.json<{ image: string }>();
    const token = await create({ image }, { description: "Shiny." });
    expect(token).toMatchObject({ symbol: "GOLD", decimals: 6, program: "token-2022" });
    expect(await balance(state.main.address, token)).toBe(1_000_000_000_000n);
    const minted = await info(token);
    expect(minted).toMatchObject({
      name: "Hilo Gold",
      supply: 1_000_000_000_000n,
      metadataIn: "mint",
      authorities: { mint: state.main.address, metadata: state.main.address },
    });
    expect(minted.authorities.freeze).toBeUndefined();
    expect(line("New address")).toBe(token.address);
    expect(line("Supply")).toBe("1000000 GOLD, all to this wallet");
    expect(line("Freeze authority")).toMatch(/^None/);
    expect(line("Arrives in your wallet")).toBe("1000000 GOLD");

    const uri = line("Metadata file") ?? "";
    expect(uri).toMatch(/^http:\/\/127\.0\.0\.1:4317\/meta\/[0-9a-f]{32}\.json$/);
    const file = JSON.parse(
      ctx.metadata.read(uri.split("/").at(-1) ?? "")?.data.toString() ?? "",
    ) as unknown;
    expect(file).toEqual({
      name: "Hilo Gold",
      symbol: "GOLD",
      description: "Shiny.",
      image: `http://127.0.0.1:4317/meta/${image}`,
    });
  });

  it("mints more to another wallet, until the authority is revoked", async () => {
    const token = await create();
    const friend = solanaWallet(state.runner, "Friend");
    expect(await mintTo(token, "5", friend.address)).toMatchObject({ status: "succeeded" });
    expect(await balance(friend.address, token)).toBe(5_000_000n);
    expect(line("Supply after", 1)).toBe("1000005 GOLD");

    // The freeze authority never existed, so only the mint authority is left to revoke.
    expect(await revoke(token)).toMatchObject({ status: "succeeded" });
    expect(logs().at(-1)).toMatch(/GOLD has no freeze authority/);
    expect(line("Mint authority", 2)).toBe("Nobody can ever make more tokens");
    expect((await info(token)).authorities).toEqual({ metadata: state.main.address });

    expect((await mintTo(token, "1")).message).toMatch(
      /GOLD has no mint authority \(already revoked.*its supply is final/,
    );
    expect((await revoke(token)).message).toMatch(/no mint authority.*no freeze authority/);
    expect((await info(token)).supply).toBe(1_000_005_000_000n);
  });

  it("the chain itself refuses to mint after a revocation", async () => {
    const token = await create({ revokeMint: true });
    const { solana } = state.runner.ctx;
    const real = solana.mintInfo.bind(solana);
    // As if Hilo's own check were wrong: it still believes the wallet holds the authority.
    solana.mintInfo = async (...args) => {
      const mint = await real(...args);
      return { ...mint, authorities: { mint: state.main.address } };
    };
    const refused = await mintTo(token, "1");
    expect(refused.status).toBe("failed");
    expect(refused.message).toMatch(/Simulation failed: .*fixed|Simulation failed: .*supply/i);
    solana.mintInfo = real;
    expect((await info(token)).supply).toBe(1_000_000_000_000n);
  });

  it("creates one with no powers left, in the same transaction", async () => {
    const token = await create({ revokeMint: true, revokeMetadata: true, decimals: 0 });
    expect((await info(token)).authorities).toEqual({});
    expect(await balance(state.main.address, token)).toBe(1_000_000n);
    expect((await revoke(token, { metadata: true })).message).toMatch(/no metadata authority/);
  });

  it("keeps the freeze authority when asked, and revokes it later", async () => {
    const token = await create({ revokeFreeze: false });
    expect((await info(token)).authorities.freeze).toBe(state.main.address);
    expect(await revoke(token, { mint: false })).toMatchObject({ status: "succeeded" });
    expect((await info(token)).authorities.freeze).toBeUndefined();
    expect((await info(token)).authorities.mint).toBe(state.main.address);
  });

  it.each([
    [{ symbol: "  " }, {}, /needs a symbol/],
    [{ symbol: "WAYTOOLONGSYMBOL" }, {}, /too long: 16 bytes of at most 10/],
    [{ uri: "javascript:alert(1)" }, {}, /must be a link/],
    [{ supply: 0 }, { revokeMint: true }, /could never have any supply/],
    [{ supply: 1e14 }, {}, /more than a Solana token can hold.*18446744073709\.551615/],
  ])("explains what is wrong with %j", async (literals, config, message) => {
    const result = await run(
      solanaScript(
        "scr_bad",
        "token.create",
        {
          wallet: solanaWalletLiteral(state.main),
          name: "Bad",
          symbol: "BAD",
          supply: 1,
          ...literals,
        },
        config,
      ),
    );
    expect(result.message).toMatch(message);
    expect(state.confirmations.asked).toEqual([]);
  });
});

describe.skipIf(findSurfpool() === undefined || FORK_URL === undefined)(
  "classic tokens on a mainnet fork (Metaplex)",
  () => {
    const { state, create, revoke, info, line, mintTo } = nativeTokens(FORK_URL);

    it("creates, then gives everything up", async () => {
      const token = await create({ standard: "token", revokeFreeze: false });
      expect(token).toMatchObject({ symbol: "GOLD", program: "token" });
      const { address } = state.main;
      expect(await info(token)).toMatchObject({
        name: "Hilo Gold",
        metadataIn: "metaplex",
        authorities: { mint: address, freeze: address, metadata: address },
      });
      expect(line("Metaplex fee")).toBe("0.01 SOL");
      expect(await revoke(token, { metadata: true })).toMatchObject({ status: "succeeded" });
      expect((await info(token)).authorities).toEqual({});
      expect((await mintTo(token, "1")).message).toMatch(/no mint authority/);
    });
  },
);
