import { HiloError, type DynamicValues, type ExecutionContext } from "@hilo/engine";
import type { Amount, ChainRef, DataPin, DataPinType } from "@hilo/graph";
import { z } from "zod";

export const NoConfig = z.object({});

/** On-chain steps wait for blocks, so they get more time than the default. */
export const ONCHAIN_TIMEOUT_MS = 10 * 60_000;

export const confirmationsField = z.number().int().min(0).max(20).default(1);
export const slippageField = z.number().min(0).max(50).default(1);
export const deadlineField = z.number().int().min(10).max(3600).default(300);

/** A required data pin whose type comes from the node's config. */
export function dataPinOf(type: DataPinType, label: string): DataPin {
  return { type, label, accepts: [], optional: false };
}

export function numberInput(inputs: DynamicValues, name: string): number {
  const value = inputs[name];
  if (typeof value !== "number") {
    throw new HiloError("bad-value", `Expected a number in "${name}".`);
  }
  return value;
}

export function amountInput(inputs: DynamicValues, name: string): Amount {
  const value = inputs[name];
  if (typeof value !== "object" || Array.isArray(value) || !("raw" in value)) {
    throw new HiloError("bad-value", `Expected an amount in "${name}".`);
  }
  return value;
}

export function requirePositive(amount: Amount, what: string): void {
  if (amount.raw <= 0n) {
    throw new HiloError("bad-value", `${what} must be greater than zero.`);
  }
}

/** The wired network, or the script's default one. */
export function chainOrDefault(chain: ChainRef | undefined, ctx: ExecutionContext): ChainRef {
  return chain ?? ctx.defaults.chain;
}
