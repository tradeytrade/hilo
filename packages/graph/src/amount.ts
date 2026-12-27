import type { Amount, TokenRef } from "./values";

const DECIMAL = /^(\d+)(?:\.(\d+))?$/;

/** A stable identity for a token: its family, chain and address (case-insensitive only on EVM). */
export function tokenKey(token: TokenRef): string {
  // EVM addresses are case-insensitive hex; Solana's base58 is case-sensitive.
  return token.family === "solana"
    ? `solana:${token.chain}:${token.address}`
    : `evm:${String(token.chainId)}:${token.address.toLowerCase()}`;
}

/** True when both refer to the same asset on the same chain. */
export function isSameToken(a: TokenRef, b: TokenRef): boolean {
  return tokenKey(a) === tokenKey(b);
}

function assertSameToken(a: Amount, b: Amount): void {
  if (!isSameToken(a.token, b.token) || a.decimals !== b.decimals) {
    throw new Error(
      `Cannot combine ${a.token.symbol} with ${b.token.symbol}: both amounts must be the same token on the same network.`,
    );
  }
}

export function amountOf(raw: bigint, token: TokenRef): Amount {
  if (raw < 0n) {
    throw new Error(`An amount of ${token.symbol} cannot be negative.`);
  }
  return { raw, decimals: token.decimals, token };
}

/** Parses user text such as "0.01" exactly. Rejects signs, exponents and excess decimals. */
export function parseAmount(text: string, token: TokenRef): Amount {
  const match = DECIMAL.exec(text.trim());
  if (match?.[1] === undefined) {
    throw new Error(`"${text}" is not a valid amount. Use digits and a dot, for example 0.01.`);
  }
  const fraction = (match[2] ?? "").replace(/0+$/, "");
  if (fraction.length > token.decimals) {
    throw new Error(
      `"${text}" has too many decimals: ${token.symbol} supports at most ${String(token.decimals)}.`,
    );
  }
  return amountOf(BigInt(match[1] + fraction.padEnd(token.decimals, "0")), token);
}

/** Exact decimal text without trailing zeros, e.g. "1204.7". */
export function formatUnits(raw: bigint, decimals: number): string {
  const digits = raw.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return fraction === "" ? whole : `${whole}.${fraction}`;
}

export function formatAmount(amount: Amount): string {
  return `${formatUnits(amount.raw, amount.decimals)} ${amount.token.symbol}`;
}

export function addAmounts(a: Amount, b: Amount): Amount {
  assertSameToken(a, b);
  return amountOf(a.raw + b.raw, a.token);
}

export function subtractAmounts(a: Amount, b: Amount): Amount {
  assertSameToken(a, b);
  if (b.raw > a.raw) {
    throw new Error(
      `Cannot subtract ${formatAmount(b)} from ${formatAmount(a)}: the result is negative.`,
    );
  }
  return amountOf(a.raw - b.raw, a.token);
}

/** Negative when a < b, zero when equal, positive when a > b. */
export function compareAmounts(a: Amount, b: Amount): number {
  assertSameToken(a, b);
  return a.raw < b.raw ? -1 : a.raw > b.raw ? 1 : 0;
}

/** A finite, non-negative number as an exact fraction of its shortest decimal text. */
function toFraction(value: number): { numerator: bigint; denominator: bigint } {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`An amount can only be scaled by a non-negative number, got ${String(value)}.`);
  }
  const [mantissa = "0", exponentText = "0"] = value.toString().split("e");
  const [whole = "0", fraction = ""] = mantissa.split(".");
  const exponent = Number(exponentText) - fraction.length;
  const digits = BigInt(whole + fraction);
  return exponent >= 0
    ? { numerator: digits * 10n ** BigInt(exponent), denominator: 1n }
    : { numerator: digits, denominator: 10n ** BigInt(-exponent) };
}

/** Plain decimal text for a non-negative number: 1e-7 becomes "0.0000001". */
export function numberToDecimal(value: number): string {
  const { numerator, denominator } = toFraction(value);
  return formatUnits(numerator, denominator.toString().length - 1);
}

/** amount × number, exact, rounded down to whole base units. */
export function multiplyAmount(amount: Amount, factor: number): Amount {
  const { numerator, denominator } = toFraction(factor);
  return amountOf((amount.raw * numerator) / denominator, amount.token);
}

/** amount ÷ number, exact, rounded down to whole base units. */
export function divideAmount(amount: Amount, divisor: number): Amount {
  const { numerator, denominator } = toFraction(divisor);
  if (numerator === 0n) {
    throw new Error("Cannot divide an amount by zero.");
  }
  return amountOf((amount.raw * denominator) / numerator, amount.token);
}
