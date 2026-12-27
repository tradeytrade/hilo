import { minimumOut } from "@hilo/chain";
import { HiloError } from "@hilo/engine";
import type { SolanaTokenRef } from "@hilo/graph";
import type { Instruction } from "@solana/kit";
import { amountText, describeSpends, networkName, solText, walletLine } from "../runs/solana-words";
import { TooLargeError, type SolanaCreation, type SolanaPipeline } from "../tx/solana-pipeline";
import type { WalletChanges } from "../tx/solana-tx-chain";
import type { CreatePlanRequest } from "./provider";

/** A new token's accounts cost a few hundredths of a SOL at most. More means something else. */
const MAX_RENT = 50_000_000n;
/** Nobody can trade between the creation and the first buy, so its price cannot move. */
const SLIPPAGE_PCT = 1;

export interface LaunchCreation {
  /** The launchpad's name. */
  readonly title: string;
  readonly token: SolanaTokenRef;
  /** Raw supply. */
  readonly supply: bigint;
  /** Lamports the creator spends at once. 0 for none. */
  readonly firstBuy: bigint;
  readonly create: Instruction;
  /** The creator's buy, for at least `minOut` tokens. */
  readonly buy: (minOut: bigint) => Promise<readonly Instruction[]>;
  /** Dialog lines of this launchpad only. */
  readonly lines: readonly (readonly [string, string])[];
  readonly meta?: Readonly<Record<string, string>>;
}

/**
 * Plans a creation on a launchpad, with or without the creator's first buy, all in one transaction.
 * A simulation says what the accounts cost and how many tokens the buy brings.
 */
export async function planLaunch(
  pipeline: Pick<SolanaPipeline, "preview">,
  { chainKey, wallet, name, symbol, uri }: Omit<CreatePlanRequest, "options">,
  { title, token, supply, firstBuy, create, buy, lines, meta }: LaunchCreation,
): Promise<SolanaCreation> {
  const buys = firstBuy > 0n;
  const plan = async (minOut: bigint): Promise<readonly Instruction[]> =>
    buys ? [create, ...(await buy(minOut))] : [create];

  let changes: WalletChanges;
  try {
    changes = await pipeline.preview({ chainKey, wallet, instructions: await plan(1n) });
  } catch (error) {
    if (error instanceof TooLargeError) {
      throw new HiloError(
        "bad-value",
        `Creating this token and buying it does not fit in one transaction: the name, symbol and metadata link are ${String(error.excess)} bytes too long together. Shorten them, or leave First buy empty and buy afterwards.`,
      );
    }
    throw error;
  }
  const rent = -changes.sol - firstBuy;
  if (rent < 0n || rent > MAX_RENT) {
    throw new HiloError(
      "rejected",
      `${title} would take ${solText(chainKey, -changes.sol)} to create this token${buys ? ` and buy ${solText(chainKey, firstBuy)} of it` : ""}, which is not what its accounts cost. Nothing was sent.`,
    );
  }
  const bought = changes.tokens.get(token.address)?.raw ?? 0n;
  const minOut = minimumOut(bought, SLIPPAGE_PCT);
  return {
    instructions: await plan(minOut),
    spends: buys ? [{ token: "native", amount: firstBuy }] : [],
    rent,
    ...(buys ? { receives: { token: token.address, amount: minOut } } : {}),
    title: `Create token ${symbol} on ${title}${buys ? `, buying with ${solText(chainKey, firstBuy)}` : ""}`,
    lines: [
      ["Wallet", walletLine(wallet)],
      ["Token", `${name} (${symbol})`],
      ["Launchpad", `${title}, paired with SOL`],
      ["Supply", `${amountText(token, supply)}, for sale on its curve`],
      ["Your first buy", buys ? solText(chainKey, firstBuy) : "None"],
      ...(buys ? [["You get (quoted)", amountText(token, bought)] as const] : []),
      ...lines,
      ["Authorities", "None: the supply is final and nobody can freeze tokens"],
      ["Metadata file", uri === "" ? "None" : uri],
      ["Account rent", `${solText(chainKey, rent)}, for the token and its accounts`],
      ["Network", networkName(chainKey)],
    ],
    describe: describeSpends(chainKey, token),
    ...(meta === undefined ? {} : { meta }),
  };
}
