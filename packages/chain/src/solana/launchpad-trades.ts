import type { Instruction } from "@solana/kit";
import { DBC_INSTRUCTIONS, DBC_PROGRAM_ADDRESS } from "./dbc";
import { startsWith } from "./instruction";
import {
  PUMP_AMM_INSTRUCTIONS,
  PUMP_AMM_PROGRAM_ADDRESS,
  PUMP_INSTRUCTIONS,
  PUMP_PROGRAM_ADDRESS,
} from "./pump";

/** The trades of each launchpad and its exchange. Creating and graduating tokens are not trades. */
const TRADES: Readonly<Record<string, readonly (readonly number[])[]>> = {
  [PUMP_PROGRAM_ADDRESS]: [PUMP_INSTRUCTIONS.buyExactQuoteInV3, PUMP_INSTRUCTIONS.sellV3],
  [PUMP_AMM_PROGRAM_ADDRESS]: [
    PUMP_AMM_INSTRUCTIONS.buyExactQuoteInV2,
    PUMP_AMM_INSTRUCTIONS.sellV2,
  ],
  [DBC_PROGRAM_ADDRESS]: [DBC_INSTRUCTIONS.swap2],
};

export const LAUNCHPAD_PROGRAMS: ReadonlySet<string> = new Set(Object.keys(TRADES));

/** Whether an instruction is a buy or a sale on a launchpad Hilo knows. */
export function isLaunchpadTrade(
  instruction: Pick<Instruction, "programAddress" | "data">,
): boolean {
  const { data } = instruction;
  return (
    data !== undefined &&
    (TRADES[instruction.programAddress]?.some((start) => startsWith(data, start)) ?? false)
  );
}
