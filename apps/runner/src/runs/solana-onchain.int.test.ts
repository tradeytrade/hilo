import { USDC_MINT, WRAPPED_SOL_MINT } from "@hilo/chain";
import { findSurfpool } from "@hilo/chain/testing";
import { parseAmount, type SolanaAddress, type TokenRef } from "@hilo/graph";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token-2022";
import { describe, expect, it } from "vitest";
import { literal } from "../testing/onchain-harness";
import {
  FORK_URL,
  refreshPools,
  setFeeMint,
  SOL,
  solanaScript,
  solanaWallet,
  solanaWalletLiteral,
  surfnet,
  type SolanaScriptWallet,
} from "../testing/solana-harness";
import { solanaSuite } from "../testing/solana-suite";

/** Public sample addresses (the Solana cookbook's vector), used as mints. */
const PLAIN = "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress;
const TAXED = "7QPgyQwNLqnoSwHEuK8wKy2Y3Ani6EHoZRihTuWkwxbc" as SolanaAddress;

describe.skipIf(findSurfpool() === undefined)("Solana actions on a local Surfpool", () => {
  const { state, run, scheduled, output, token, balance, line } = solanaSuite();

  const transfer = (to: unknown, amount: string, of: TokenRef = SOL) =>
    solanaScript("scr_send", "action.transfer", {
      from: solanaWalletLiteral(state.main),
      to,
      amount: literal({ type: "amount", value: parseAmount(amount, of) }),
    });

  it("sends SOL between two wallets", async () => {
    const before = await balance(state.savings.address);
    expect(await run(transfer(solanaWalletLiteral(state.savings), "0.25"))).toEqual({
      status: "succeeded",
      message: undefined,
    });
    expect((await balance(state.savings.address)) - before).toBe(250_000_000n);
    expect(state.confirmations.asked[0]?.title).toBe("Send 0.25 SOL");
    expect(line("Leaves your wallet")).toBe("0.25 SOL");
  });

  it("keeps what is sent to a wallet the same run created, and can spend it", async () => {
    const script = transfer(undefined, "0.25") as {
      nodes: { id: string; literals: Record<string, unknown> }[];
      edges: unknown[];
    };
    const [start, act] = script.nodes;
    if (start === undefined || act === undefined) {
      throw new Error("unexpected script");
    }
    const { to: _, ...literals } = act.literals;
    const wire = (id: string, from: string, fromPin: string, to: string, toPin: string) => ({
      id,
      from: { node: from, pin: fromPin },
      to: { node: to, pin: toPin },
    });
    const creating = {
      ...script,
      nodes: [
        start,
        {
          id: "new",
          type: "wallet.create",
          position: { x: 0, y: 0 },
          literals: { label: "Savings" },
          config: { family: "solana" },
        },
        { ...act, literals },
      ],
      edges: [
        wire("a", start.id, "exec", "new", "exec"),
        wire("b", "new", "exec", act.id, "exec"),
        wire("c", "new", "wallet", act.id, "to"),
      ],
    };
    expect(await run(creating)).toEqual({ status: "succeeded", message: undefined });
    // In the list of wallets, with the money, under a label of its own.
    const made = state.runner.ctx.wallets.list().find(({ label }) => label === "Savings 2");
    expect(made).toMatchObject({
      family: "solana",
      id: (output("new", "wallet") as { id: string }).id,
    });
    const fresh = made as SolanaScriptWallet;
    expect(await balance(fresh.address)).toBe(250_000_000n);

    // And Hilo holds its key: the money can leave again.
    const back = solanaScript("scr_back", "action.transfer", {
      from: solanaWalletLiteral(fresh),
      to: solanaWalletLiteral(state.main),
      amount: literal({ type: "amount", value: parseAmount("0.2", SOL) }),
    });
    expect(await run(back)).toEqual({ status: "succeeded", message: undefined });
    expect(await balance(fresh.address)).toBeLessThan(50_000_000n);
  });

  it("opens the recipient's token account once, and shows its rent", async () => {
    await surfnet(state.surfpool.rpcUrl, "surfnet_setMint", [
      PLAIN,
      { decimals: 6 },
      TOKEN_PROGRAM_ADDRESS,
    ]);
    const plain = await token(PLAIN);
    await state.runner.ctx.solana.fundTokenOnFork(state.main.address, plain, 10_000_000n);
    // A wallet that never held the token, whatever earlier tests did.
    const fresh = solanaWallet(state.runner, "Fresh");
    const script = transfer(solanaWalletLiteral(fresh), "2.5", plain);
    expect(await run(script)).toEqual({ status: "succeeded", message: undefined });
    expect(await balance(fresh.address, plain)).toBe(2_500_000n);
    expect(await balance(state.main.address, plain)).toBe(7_500_000n);
    const listed = await state.runner.call("GET", "/api/v1/wallets/balances?chain=solana-fork");
    const { balances } = listed.json<{ balances: { walletId: string; tokens: unknown[] }[] }>();
    expect(balances.find(({ walletId }) => walletId === fresh.id)?.tokens).toMatchObject([
      { raw: "2500000", decimals: 6, token: { address: PLAIN } },
    ]);
    expect(line("Account rent")).toMatch(
      /^0\.00\d+ SOL, to open the recipient's GcXb…DBBv account$/,
    );
    expect(line("Leaves your wallet")).toMatch(/^0\.00\d+ SOL and 2\.5 GcXb…DBBv$/);

    expect((await run(script)).status).toBe("succeeded");
    expect(line("Account rent", 1)).toBeUndefined();
    expect(line("Leaves your wallet", 1)).toBe("2.5 GcXb…DBBv");
    expect(await balance(fresh.address, plain)).toBe(5_000_000n);
  });

  it("a scheduled run sends within its grant, without asking", async () => {
    await surfnet(state.surfpool.rpcUrl, "surfnet_setMint", [
      PLAIN,
      { decimals: 6 },
      TOKEN_PROGRAM_ADDRESS,
    ]);
    const plain = await token(PLAIN);
    await state.runner.ctx.solana.fundTokenOnFork(state.main.address, plain, 10_000_000n);
    state.runner.ctx.limits.set("solana-fork", PLAIN, { perTx: 10n ** 7n, perDay: 10n ** 8n });
    const fresh = solanaWallet(state.runner, "Fresh");
    const budgets = [
      { token: "native", symbol: "SOL", decimals: 9, perTx: 1n, total: 10_000_000n },
      { token: PLAIN, symbol: plain.symbol, decimals: 6, perTx: 2_000_000n, total: 2_000_000n },
    ];
    const script = transfer(solanaWalletLiteral(fresh), "2", plain);
    const refused = await scheduled(script, { budgets });
    expect(refused).toMatchObject({ status: "failed", spent: [0n, 0n] });
    expect(refused.message).toMatch(/not an allowed recipient/);

    const { status, message, spent } = await scheduled(script, {
      budgets,
      recipients: [fresh.address],
    });
    expect({ status, message }).toEqual({ status: "succeeded", message: undefined });
    expect(await balance(fresh.address, plain)).toBe(2_000_000n);
    // The fee and the rent of the recipient's account.
    const rent = await state.runner.ctx.solana.rentExemption("solana-fork", 165);
    expect((spent[0] ?? 0n) - rent).toBeGreaterThanOrEqual(5_000n);
    expect((spent[0] ?? 0n) - rent).toBeLessThan(20_000n);
    expect(spent[1]).toBe(2_000_000n);
    expect(state.confirmations.asked).toEqual([]);
  });

  it("shows what arrives after a Token-2022 transfer fee", async () => {
    await setFeeMint(state.surfpool.rpcUrl, TAXED, "TAX", 150);
    const taxed = await token(TAXED);
    await state.runner.ctx.solana.fundTokenOnFork(state.main.address, taxed, 10_000_000n);
    const fresh = solanaWallet(state.runner, "Fresh");
    expect(await run(transfer(solanaWalletLiteral(fresh), "1", taxed))).toEqual({
      status: "succeeded",
      message: undefined,
    });
    expect(line("Transfer fee")).toBe("0.015 TAX, kept by the token");
    expect(line("They receive")).toBe("0.985 TAX");
    expect(await balance(fresh.address, taxed)).toBe(985_000n);
  });

  it("refuses recipients that lose funds, and a token the script mislabels", async () => {
    await surfnet(state.surfpool.rpcUrl, "surfnet_setMint", [
      PLAIN,
      { decimals: 6 },
      TOKEN_PROGRAM_ADDRESS,
    ]);
    const to = (value: SolanaAddress) => literal({ type: "address", value });
    expect((await run(transfer(to(PLAIN), "0.1"))).message).toMatch(/not a wallet/);
    expect(
      (await run(transfer(to(TOKEN_PROGRAM_ADDRESS as string as SolanaAddress), "0.1"))).message,
    ).toMatch(/it is a program/);
    const fake = { ...(await token(PLAIN)), symbol: "USDC" };
    expect((await run(transfer(to(state.savings.address), "1", fake))).message).toMatch(
      /The script calls .* "USDC"/,
    );
    expect(state.confirmations.asked).toEqual([]);
  });

  it("explains a swap on an empty network", async () => {
    await surfnet(state.surfpool.rpcUrl, "surfnet_setMint", [
      PLAIN,
      { decimals: 6 },
      TOKEN_PROGRAM_ADDRESS,
    ]);
    const buy = solanaScript("scr_buy", "action.buyToken", {
      wallet: solanaWalletLiteral(state.main),
      token: literal({ type: "token", value: await token(PLAIN) }),
      amount: literal({ type: "amount", value: parseAmount("0.1", SOL) }),
    });
    expect((await run(buy)).message).toMatch(/has no Jupiter program.*pnpm start --solana/);
  });
});

/**
 * Real Jupiter quotes against real mainnet pools, executed on a local fork. Needs the network:
 * set SOLANA_MAINNET_RPC_URL (Surfpool only reads from it).
 */
describe.skipIf(findSurfpool() === undefined || FORK_URL === undefined)("Jupiter on a fork", () => {
  const { state, run, scheduled, token, balance, line } = solanaSuite(FORK_URL);

  it("buys USDC with SOL, sells half back, and leaves no wrapped SOL", async () => {
    const usdc = await token(USDC_MINT);
    expect(usdc).toMatchObject({ symbol: "USDC", decimals: 6 });
    // Jupiter quotes the live market, and the fork's pools stand still: leave room for drift.
    const bought = await run(
      solanaScript(
        "scr_buy",
        "action.buyToken",
        {
          wallet: solanaWalletLiteral(state.main),
          token: literal({ type: "token", value: usdc }),
          amount: literal({ type: "amount", value: parseAmount("0.5", SOL) }),
        },
        { slippagePct: 3 },
      ),
    );
    expect(bought).toEqual({ status: "succeeded", message: undefined });
    const held = await balance(state.main.address, usdc);
    expect(held).toBeGreaterThan(0n);
    expect(line("Route")).toMatch(/^Jupiter: /);
    expect(line("Account rent")).toMatch(/to open this wallet's USDC account/);

    const before = await balance(state.main.address);
    await refreshPools(state.surfpool.rpcUrl, state.runner, state.main.address);
    const sold = await run(
      solanaScript(
        "scr_sell",
        "action.sellToken",
        {
          wallet: solanaWalletLiteral(state.main),
          amount: literal({
            type: "amount",
            value: { raw: held / 2n, decimals: usdc.decimals, token: usdc },
          }),
        },
        { slippagePct: 3 },
      ),
    );
    expect(sold).toEqual({ status: "succeeded", message: undefined });
    expect(await balance(state.main.address)).toBeGreaterThan(before);
    expect(await balance(state.main.address, usdc)).toBe(held - held / 2n);
    expect(await balance(state.main.address, await token(WRAPPED_SOL_MINT))).toBe(0n);
  }, 120_000);

  it("a scheduled run buys through Jupiter within its grant", async () => {
    const usdc = await token(USDC_MINT);
    const script = solanaScript("scr_dca", "action.buyToken", {
      wallet: solanaWalletLiteral(state.main),
      token: literal({ type: "token", value: usdc }),
      amount: literal({ type: "amount", value: parseAmount("0.01", SOL) }),
    });
    const budgets = [
      { token: "native", symbol: "SOL", decimals: 9, perTx: 10_000_000n, total: 20_000_000n },
    ];
    const before = await balance(state.main.address, usdc);
    expect((await scheduled(script, { budgets })).message).toMatch(/Swaps are not allowed/);
    const { status, message, spent } = await scheduled(script, { budgets, swaps: true });
    expect({ status, message }).toEqual({ status: "succeeded", message: undefined });
    expect(await balance(state.main.address, usdc)).toBeGreaterThan(before);
    expect(spent[0]).toBeGreaterThan(10_000_000n);
    expect(state.confirmations.asked).toEqual([]);
  }, 120_000);

  it("unwraps SOL the wallet already held wrapped, and says so", async () => {
    const wrapped = await token(WRAPPED_SOL_MINT);
    await state.runner.ctx.solana.fundTokenOnFork(state.main.address, wrapped, 1_000_000_000n);
    const result = await run(
      solanaScript("scr_buy_wrapped", "action.buyToken", {
        wallet: solanaWalletLiteral(state.main),
        token: literal({ type: "token", value: await token(USDC_MINT) }),
        amount: literal({ type: "amount", value: parseAmount("0.1", SOL) }),
      }),
    );
    expect(result).toEqual({ status: "succeeded", message: undefined });
    expect(line("Also unwraps")).toBe("1 SOL this wallet holds as wrapped SOL");
    expect(await balance(state.main.address, wrapped)).toBe(0n);
  }, 120_000);
});
