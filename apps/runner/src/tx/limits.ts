import { findChain, networkOfChain } from "@hilo/graph";
import { z } from "zod";
import type { HiloDatabase } from "../db/database";
import { getSetting, setSetting } from "../db/settings";
import { ledgerText, networkId, type LedgerNetwork } from "./ledger-network";
import { isLimitPreset, presetLimits, type LimitPreset } from "./mainnet-limits";
import type { Spend, TxStore } from "./tx-store";

const KEY = "spending-limits";
const PRESET_KEY = "mainnet-limits";
const DAY_MS = 24 * 60 * 60 * 1000;
const ONE_ETH = 10n ** 18n;
const ONE_SOL = 10n ** 9n;

/** Limits for one token on one chain, as raw amounts (ADR-0006). */
export interface Limit {
  readonly perTx: bigint;
  readonly perDay: bigint;
  /** Mainnet only: above this, a send needs the vault password even within the limits. */
  readonly passwordAbove?: bigint;
  /** How to show the amounts, read from the token when the limit was set. */
  readonly symbol?: string;
  readonly decimals?: number;
}

const Stored = z.record(
  // `chainId:token` on EVM (lowercase), `network-key:token` on Solana (base58 keeps its case).
  z
    .string()
    .regex(/^(\d+:(native|0x[0-9a-f]{40})|solana(-[a-z]+)?:(native|[1-9A-HJ-NP-Za-km-z]{32,44}))$/),
  z.object({
    perTx: z.string().regex(/^\d+$/),
    perDay: z.string().regex(/^\d+$/),
    passwordAbove: z.string().regex(/^\d+$/).optional(),
    symbol: z.string().max(32).optional(),
    decimals: z.number().int().min(0).max(36).optional(),
  }),
);

type StoredLimit = z.infer<typeof Stored>[string];

function stored(limit: Limit): StoredLimit {
  return {
    perTx: limit.perTx.toString(),
    perDay: limit.perDay.toString(),
    ...(limit.passwordAbove === undefined ? {} : { passwordAbove: limit.passwordAbove.toString() }),
    ...(limit.symbol === undefined ? {} : { symbol: limit.symbol }),
    ...(limit.decimals === undefined ? {} : { decimals: limit.decimals }),
  };
}

/** ETH and BNB: 1 per transaction, 5 per rolling 24 hours. Other coins are scaled (ADR-0024). */
export const NATIVE_DEFAULT: Limit = { perTx: ONE_ETH, perDay: 5n * ONE_ETH };
/** The same rule in SOL (9 decimals, where ETH has 18). */
export const SOL_NATIVE_DEFAULT: Limit = { perTx: ONE_SOL, perDay: 5n * ONE_SOL };

/** A mainnet limit without a threshold of its own asks for the password above a fifth of it. */
const THRESHOLD_SHARE = 5n;

export function isMainnet(network: LedgerNetwork): boolean {
  return findChain(network)?.network === "mainnet";
}

/** A coin's limit before anyone sets one. On mainnet the preset decides, and "none" has none. */
function nativeDefault(network: LedgerNetwork, preset: LimitPreset): Limit | undefined {
  const of = networkOfChain(network);
  if (of !== undefined && isMainnet(network)) {
    if (preset === "none") {
      return undefined;
    }
    const thousandth = (typeof network === "number" ? ONE_ETH : ONE_SOL) / 1_000n;
    const [passwordAbove, perTx, perDay] = presetLimits(preset, of.key);
    return {
      passwordAbove: passwordAbove * thousandth,
      perTx: perTx * thousandth,
      perDay: perDay * thousandth,
    };
  }
  if (typeof network !== "number") {
    return SOL_NATIVE_DEFAULT;
  }
  const scale = BigInt(networkOfChain(network)?.coinScale ?? 1);
  return { perTx: NATIVE_DEFAULT.perTx * scale, perDay: NATIVE_DEFAULT.perDay * scale };
}

export function limitKey(network: LedgerNetwork, token: string): string {
  return `${networkId(network)}:${ledgerText(network, token)}`;
}

export interface LimitVerdict {
  /** Undefined when a click is enough; otherwise why the vault password is needed. */
  readonly stepUp: string | undefined;
}

export interface LimitOptions {
  /** The transaction this one replaces. */
  readonly replacing?: string;
  readonly besides?: readonly Spend[];
  readonly fee?: { readonly amount: bigint; readonly text: string };
  /**
   * A grant or rule covers it, and its password was given then: mainnet's smaller amount for the
   * password does not count, only the limits do (ADR-0028 §C3).
   */
  readonly preauthorized?: boolean;
}

/**
 * Spending limits per wallet and token: per transaction and per rolling 24 hours (ADR-0019).
 * Within them a confirmation is enough; above them, for a token without a limit, or on mainnet above
 * the preset's smaller amount, the vault password is needed too. With the "none" preset only limits
 * the user set themselves count. All of it changes only with the password (see the routes).
 */
export class SpendingLimits {
  constructor(
    private readonly db: HiloDatabase,
    private readonly store: TxStore,
    private readonly now: () => number = Date.now,
  ) {}

  all(): Record<string, Limit> {
    const raw = getSetting(this.db, KEY);
    const parsed = raw === undefined ? {} : Stored.parse(JSON.parse(raw));
    return Object.fromEntries(
      Object.entries(parsed).map(([key, limit]) => [
        key,
        {
          perTx: BigInt(limit.perTx),
          perDay: BigInt(limit.perDay),
          ...(limit.passwordAbove === undefined
            ? {}
            : { passwordAbove: BigInt(limit.passwordAbove) }),
          ...(limit.symbol === undefined ? {} : { symbol: limit.symbol }),
          ...(limit.decimals === undefined ? {} : { decimals: limit.decimals }),
        },
      ]),
    );
  }

  limitFor(network: LedgerNetwork, token: string): Limit | undefined {
    return (
      this.all()[limitKey(network, token)] ??
      (token === "native" ? nativeDefault(network, this.preset) : undefined)
    );
  }

  /** Mainnet's limits as a whole. "careful" until one is chosen. */
  get preset(): LimitPreset {
    const kept = getSetting(this.db, PRESET_KEY);
    return isLimitPreset(kept) ? kept : "careful";
  }

  /**
   * Chooses mainnet's limits. Limits set for single coins and tokens on mainnet go, so what was
   * chosen is what applies; new ones can be set on top. The caller checked the vault's password.
   */
  choose(preset: LimitPreset): void {
    const kept = Object.entries(this.all()).filter(([key]) => {
      const [id = ""] = key.split(":");
      return !isMainnet(/^\d+$/.test(id) ? Number(id) : (id as LedgerNetwork));
    });
    this.db.transaction(() => {
      setSetting(this.db, PRESET_KEY, preset);
      setSetting(
        this.db,
        KEY,
        JSON.stringify(Object.fromEntries(kept.map(([key, value]) => [key, stored(value)]))),
      );
    });
  }

  /** No limits: a token without one of its own is not a reason to ask for the password. */
  #unlimited(network: LedgerNetwork): boolean {
    return isMainnet(network) && this.preset === "none";
  }

  set(network: LedgerNetwork, token: string, limit: Limit): void {
    if (limit.perTx > limit.perDay) {
      throw new Error("The limit per transaction cannot be above the limit per day.");
    }
    const { passwordAbove = limit.perTx / THRESHOLD_SHARE } = limit;
    if (passwordAbove > limit.perTx) {
      throw new Error(
        "The amount that needs the password cannot be above the limit per transaction.",
      );
    }
    const kept = isMainnet(network) ? { ...limit, passwordAbove } : limit;
    const next = Object.fromEntries(
      Object.entries(this.all()).map(([key, value]) => [key, stored(value)]),
    );
    next[limitKey(network, token)] = stored(kept);
    setSetting(this.db, KEY, JSON.stringify(next));
  }

  /**
   * Removes a set limit. The native coin goes back to the default; a token without a limit always
   * needs the vault password. Returns whether there was one.
   */
  remove(network: LedgerNetwork, token: string): boolean {
    const all = this.all();
    const key = limitKey(network, token);
    if (!(key in all)) {
      return false;
    }
    const next = Object.fromEntries(
      Object.entries(all)
        .filter(([other]) => other !== key)
        .map(([other, value]) => [other, stored(value)]),
    );
    setSetting(this.db, KEY, JSON.stringify(next));
    return true;
  }

  /**
   * The most one transaction may move of a token without the password. "none" where it has no limit
   * on purpose; undefined where it was never set, so it always takes the password.
   */
  perTx(network: LedgerNetwork, token: string): bigint | "none" | undefined {
    const limit = this.limitFor(network, token);
    return limit?.perTx ?? (this.#unlimited(network) ? "none" : undefined);
  }

  /** What a wallet spent of a token in the rolling 24 hours the limits count. */
  spentToday(wallet: string, network: LedgerNetwork, token: string): bigint {
    return this.store.spentSince(wallet, network, token, this.now() - DAY_MS);
  }

  /**
   * Whether these spends fit the limits. `replacing` leaves out an original transaction's own
   * spends, for a Speed up of it. `besides` is what the same approval already spends. `fee` is the
   * most the network can charge: it counts toward the native coin's 24 hours, not its amount per
   * transaction, as in schedule budgets.
   */
  check(
    wallet: string,
    network: LedgerNetwork,
    spends: readonly Spend[],
    describe: (spend: Spend) => string,
    { replacing, besides = [], fee, preauthorized = false }: LimitOptions = {},
  ): LimitVerdict {
    const spentOf = (token: string): bigint =>
      besides
        .filter((other) => other.token === token)
        .reduce(
          (total, { amount }) => total + amount,
          this.store.spentSince(wallet, network, token, this.now() - DAY_MS, replacing),
        );
    for (const spend of spends) {
      if (spend.amount === 0n) {
        continue;
      }
      const limit = this.limitFor(network, spend.token);
      if (limit === undefined && this.#unlimited(network)) {
        continue;
      }
      if (limit === undefined) {
        return { stepUp: `${describe(spend)}: this token has no spending limit set.` };
      }
      if (spend.amount > limit.perTx) {
        return { stepUp: `${describe(spend)} is above your limit per transaction.` };
      }
      if (spentOf(spend.token) + spend.amount > limit.perDay) {
        return { stepUp: `${describe(spend)} would go above your limit for 24 hours.` };
      }
      if (
        !preauthorized &&
        limit.passwordAbove !== undefined &&
        spend.amount > limit.passwordAbove
      ) {
        return {
          stepUp: `${describe(spend)} is above what Hilo sends on mainnet without your password.`,
        };
      }
    }
    const daily = this.limitFor(network, "native")?.perDay;
    if (fee !== undefined && fee.amount > 0n && daily !== undefined) {
      const sent = spends
        .filter(({ token }) => token === "native")
        .reduce((total, { amount }) => total + amount, 0n);
      if (spentOf("native") + sent + fee.amount > daily) {
        return {
          stepUp: `The network fee (up to ${fee.text}) would go above your limit for 24 hours.`,
        };
      }
    }
    return { stepUp: undefined };
  }
}
