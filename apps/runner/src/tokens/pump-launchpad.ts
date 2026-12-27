import {
  PUMP_ACCUMULATOR_BYTES,
  PUMP_AMM_PROGRAM_ADDRESS,
  PUMP_CURVE_BYTES,
  PUMP_DECIMALS,
  PUMP_PROGRAM_ADDRESS,
  decodeBondingCurve,
  decodePumpAmmConfig,
  decodePumpGlobal,
  decodePumpPool,
  pumpAddresses,
  pumpCurveTrade,
  pumpGraduate,
  pumpPoolTrade,
  type PumpGlobal,
  type PumpPool,
  type SolanaClients,
} from "@hilo/chain";
import { HiloError } from "@hilo/engine";
import type { SolanaAddress, SolanaChainKey } from "@hilo/graph";
import type { Launchpad, LaunchPlan, LaunchStatus, LaunchTrade } from "./launchpad";

const UNIT = 10n ** BigInt(PUMP_DECIMALS);
const PUMP = PUMP_PROGRAM_ADDRESS as string as SolanaAddress;
const PUMP_AMM = PUMP_AMM_PROGRAM_ADDRESS as string as SolanaAddress;

function unreadable(what: string): HiloError {
  return new HiloError("node-failed", `Could not read the settings of ${what}. Try again.`);
}

/** pump.fun's settings, which name its current fee recipients. */
export async function readPumpGlobal(
  solana: SolanaClients,
  chainKey: SolanaChainKey,
): Promise<PumpGlobal> {
  const [account] = await solana.accounts(chainKey, [await pumpAddresses.global()]);
  const global = account?.owner === PUMP ? decodePumpGlobal(account.data) : undefined;
  if (global === undefined) {
    throw unreadable("pump.fun");
  }
  return global;
}

/** pump.fun, whose tokens graduate to PumpSwap. Hilo trades its SOL pairs. */
export class PumpLaunchpad implements Launchpad {
  readonly title = "pump.fun";
  readonly exchange = "PumpSwap";
  readonly graduationCreates = false;

  constructor(private readonly solana: SolanaClients) {}

  async status(chainKey: SolanaChainKey, mint: SolanaAddress): Promise<LaunchStatus | undefined> {
    const [curveAccount, globalAccount, poolAccount] = await this.solana.accounts(chainKey, [
      await pumpAddresses.bondingCurve(mint),
      await pumpAddresses.global(),
      await pumpAddresses.pool(mint),
    ]);
    const curve = curveAccount?.owner === PUMP ? decodeBondingCurve(curveAccount.data) : undefined;
    const global = globalAccount === undefined ? undefined : decodePumpGlobal(globalAccount.data);
    if (curve === undefined || global === undefined) {
      return undefined;
    }
    const direct = curve.solPaired && !curve.cashback;
    if (!curve.complete) {
      const sold = global.initialRealTokens - curve.realTokens;
      return {
        phase: "curve",
        progressPct: Number((sold * 10_000n) / global.initialRealTokens) / 100,
        direct,
        lamportsPerToken:
          curve.solPaired && curve.virtualTokens > 0n
            ? (curve.virtualQuote * UNIT) / curve.virtualTokens
            : undefined,
      };
    }
    const pool = poolAccount?.owner === PUMP_AMM ? decodePumpPool(poolAccount.data) : undefined;
    // One paired with another token has its pool elsewhere: Jupiter knows it.
    if (pool === undefined && curve.solPaired) {
      return { phase: "graduating", progressPct: 100, direct: false, lamportsPerToken: undefined };
    }
    return {
      phase: "graduated",
      progressPct: 100,
      direct: direct && pool !== undefined,
      lamportsPerToken: pool === undefined ? undefined : await this.#poolPrice(chainKey, pool),
    };
  }

  async trade(request: LaunchTrade, where: "curve" | "graduated"): Promise<LaunchPlan> {
    const { chainKey, owner, side, mint, amount, minOut } = request;
    const { token } = mint;
    const base = {
      side,
      mint: token.address,
      program: token.program ?? "token-2022",
      user: owner,
      amount,
      minOut,
    } as const;
    if (where === "curve") {
      const [global, [curve, accumulator]] = await Promise.all([
        readPumpGlobal(this.solana, chainKey),
        this.solana.accounts(chainKey, [
          await pumpAddresses.bondingCurve(token.address),
          await pumpAddresses.accumulator(PUMP_PROGRAM_ADDRESS, owner),
        ]),
      ]);
      const buybackRecipient = global.buybackRecipients[0];
      if (buybackRecipient === undefined) {
        throw unreadable(this.title);
      }
      return {
        program: PUMP,
        instructions: await pumpCurveTrade({ ...base, buybackRecipient }),
        rent:
          (await this.#accumulatorRent(chainKey, accumulator)) +
          (await this.#growthRent(chainKey, curve?.data.length ?? PUMP_CURVE_BYTES)),
        unwraps: false,
      };
    }
    const [settings, poolAccount, accumulator] = await this.solana.accounts(chainKey, [
      await pumpAddresses.ammConfig(),
      await pumpAddresses.pool(token.address),
      await pumpAddresses.accumulator(PUMP_AMM_PROGRAM_ADDRESS, owner),
    ]);
    const buybackRecipient =
      settings === undefined ? undefined : decodePumpAmmConfig(settings.data)?.[0];
    const pool = poolAccount === undefined ? undefined : decodePumpPool(poolAccount.data);
    if (buybackRecipient === undefined || pool === undefined) {
      throw unreadable(this.exchange);
    }
    return {
      program: PUMP_AMM,
      instructions: await pumpPoolTrade({ ...base, buybackRecipient, pool }),
      rent: await this.#accumulatorRent(chainKey, accumulator),
      unwraps: true,
    };
  }

  async graduate({
    chainKey,
    owner,
    token,
  }: Parameters<Launchpad["graduate"]>[0]): Promise<Pick<LaunchPlan, "program" | "instructions">> {
    const { withdrawAuthority } = await readPumpGlobal(this.solana, chainKey);
    return {
      program: PUMP,
      instructions: [
        await pumpGraduate({
          mint: token.address,
          program: token.program ?? "token-2022",
          user: owner,
          withdrawAuthority,
        }),
      ],
    };
  }

  /** A wallet's first trade opens the account that counts its volume. */
  async #accumulatorRent(chainKey: SolanaChainKey, account: unknown): Promise<bigint> {
    return account === undefined ? this.solana.rentExemption(chainKey, PUMP_ACCUMULATOR_BYTES) : 0n;
  }

  /** The next trade of an old coin enlarges its curve account to today's size. */
  async #growthRent(chainKey: SolanaChainKey, size: number): Promise<bigint> {
    if (size >= PUMP_CURVE_BYTES) {
      return 0n;
    }
    const [now, before] = await Promise.all([
      this.solana.rentExemption(chainKey, PUMP_CURVE_BYTES),
      this.solana.rentExemption(chainKey, size),
    ]);
    return now - before;
  }

  async #poolPrice(chainKey: SolanaChainKey, pool: PumpPool): Promise<bigint | undefined> {
    const [base = 0n, quote = 0n] = await this.solana.tokenAmounts(chainKey, [
      pool.baseVault,
      pool.quoteVault,
    ]);
    return base === 0n ? undefined : ((quote + pool.virtualQuote) * UNIT) / base;
  }
}
