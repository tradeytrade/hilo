import type { SafetyReport } from "@hilo/engine";

/** The network's native coin. */
export interface NetworkCoin {
  readonly symbol: string;
  /** How many stand for one ETH, for thresholds (see `Network.coinScale`). */
  readonly scale: number;
}

/** What the round trip and the contract reads found. Taxes are percentages, 0 to 100. */
export interface TokenFindings {
  /** Undefined when no pool has liquidity: then nothing could be bought. */
  readonly bought: boolean;
  readonly sold: boolean;
  /** Why buying or selling failed, as the chain said it. */
  readonly failure: string | undefined;
  readonly buyTaxPct: number;
  readonly sellTaxPct: number;
  /** Native coin in the pool used, in whole coins (a display value, never money math). */
  readonly poolNative: number | undefined;
  readonly coin: NetworkCoin;
  /** An owner that has not renounced, if the token has `owner()`. */
  readonly owner: string | undefined;
  /** Functions the owner could use against holders (mint, pause, blacklist, fee changes). */
  readonly powers: readonly string[];
  /** The token is a proxy whose code can be replaced. */
  readonly upgradeable: boolean;
}

/** Below this much ETH (or as much of another coin) in the pool, a sale may move the price a lot: a warning. */
export const THIN_LIQUIDITY = 1;

/** Below this much, the pool holds almost nothing: buying is unsafe whatever the settings. */
export const NEAR_ZERO_LIQUIDITY = 0.1;

/** Rounds to 0.1 so reports read well and repeat across runs. */
function tenth(value: number): number {
  return Math.round(value * 10) / 10;
}

/**
 * Sorts findings into what blocks a buy, the admin controls someone holds over the token, and plain
 * warnings, and adds them up to a 0–100 score. A token that cannot be bought or sold is 100
 * whatever else is true: that is the honeypot case, the one that loses all the money. Taxes are
 * reported as numbers; the block judges them against its own limit.
 */
export function scoreToken(findings: TokenFindings): SafetyReport {
  const buyTaxPct = tenth(Math.max(0, findings.buyTaxPct));
  const sellTaxPct = tenth(Math.max(0, findings.sellTaxPct));
  const blocking: string[] = [];
  const adminControls: string[] = [];
  const warnings: string[] = [];
  let score = 0;
  if (!findings.bought) {
    blocking.push(`it cannot be bought (${findings.failure ?? "no route"})`);
    score = 100;
  } else if (!findings.sold) {
    blocking.push(
      `selling it fails (${findings.failure ?? "the sale reverted"}), so money put in cannot come back out`,
    );
    score = 100;
  }
  const tax = Math.max(buyTaxPct, sellTaxPct);
  if (findings.bought && tax >= 1) {
    score += Math.min(50, tax * 2);
  }
  if (
    findings.poolNative !== undefined &&
    findings.poolNative < THIN_LIQUIDITY * findings.coin.scale
  ) {
    const pool = `${findings.poolNative.toPrecision(2)} ${findings.coin.symbol}`;
    if (findings.poolNative < NEAR_ZERO_LIQUIDITY * findings.coin.scale) {
      blocking.push(`its pool holds almost nothing (${pool}), so any trade moves the price`);
      score += 50;
    } else {
      warnings.push(`its pool is thin (${pool}), so prices move a lot`);
      score += 25;
    }
  }
  if (findings.upgradeable) {
    adminControls.push("it is an upgradeable proxy: its code can be replaced at any time");
    score += 15;
  }
  if (findings.owner !== undefined) {
    adminControls.push(`it has an owner (${findings.owner}) who has not given up control`);
    score += 5;
  }
  if (findings.powers.length > 0) {
    adminControls.push(`its owner may be able to ${findings.powers.join(", ")}`);
    score += Math.min(30, findings.powers.length * 10);
  }
  return {
    riskScore: Math.min(100, Math.round(score)),
    sellable: findings.bought && findings.sold,
    buyTaxPct,
    sellTaxPct,
    blocking,
    adminControls,
    warnings,
  };
}
