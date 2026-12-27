import type { MintInfo } from "@hilo/chain";
import type { SolanaAddress, SolanaChainKey } from "@hilo/graph";
import type { Instruction } from "@solana/kit";
import type { MintToken } from "../runs/solana-words";

export type MintSide = MintInfo & { readonly token: MintToken };

/** A token's market on the launchpad it came from, as its accounts say now. */
export interface LaunchStatus {
  readonly phase: "curve" | "graduating" | "graduated";
  /** 0 to 100. */
  readonly progressPct: number;
  /** Whether Hilo can trade it there itself, against SOL. Otherwise Jupiter has to. */
  readonly direct: boolean;
  /** Lamports for one whole token, before fees. Undefined while nobody can say. */
  readonly lamportsPerToken: bigint | undefined;
}

export interface LaunchTrade {
  readonly chainKey: SolanaChainKey;
  readonly owner: SolanaAddress;
  readonly side: "buy" | "sell";
  readonly mint: MintSide;
  /** Lamports to spend, or raw tokens to sell. */
  readonly amount: bigint;
  readonly minOut: bigint;
}

export interface LaunchPlan {
  readonly program: SolanaAddress;
  readonly instructions: readonly Instruction[];
  /** Deposits for the launchpad's own accounts. The trader's token account is not included. */
  readonly rent: bigint;
  /** Whether it closes the trader's wrapped SOL account, turning all of it into SOL. */
  readonly unwraps: boolean;
}

/**
 * A launchpad (ADR-0023 §2): it sells a new token on a curve, then moves it to an exchange. Like
 * providers, it only plans; quotes come from simulating the plan.
 */
export interface Launchpad {
  readonly title: string;
  /** The exchange its tokens graduate to. */
  readonly exchange: string;
  /** Undefined when the token is not from here. */
  status(chainKey: SolanaChainKey, mint: SolanaAddress): Promise<LaunchStatus | undefined>;
  /** A trade against SOL: on the curve, or on the exchange once graduated. */
  trade(request: LaunchTrade, where: "curve" | "graduated"): Promise<LaunchPlan>;
  /** Whether graduating creates an account that signs for itself. */
  readonly graduationCreates: boolean;
  /** Moves a token whose curve sold out to its exchange. */
  graduate(request: {
    readonly chainKey: SolanaChainKey;
    readonly owner: SolanaAddress;
    readonly token: MintToken;
    /** The new account, when graduating creates one. */
    readonly account: SolanaAddress | undefined;
  }): Promise<Pick<LaunchPlan, "program" | "instructions">>;
}

export interface Launch {
  readonly launchpad: Launchpad;
  readonly status: LaunchStatus;
}

/** The launchpad a token came from, and where it stands there. */
export async function findLaunch(
  launchpads: readonly Launchpad[],
  chainKey: SolanaChainKey,
  mint: SolanaAddress,
): Promise<Launch | undefined> {
  const found = await Promise.all(
    launchpads.map(async (launchpad) => {
      const status = await launchpad.status(chainKey, mint);
      return status === undefined ? undefined : { launchpad, status };
    }),
  );
  return found.find((each) => each !== undefined);
}
