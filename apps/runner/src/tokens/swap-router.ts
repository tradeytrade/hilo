import {
  JUPITER_PROGRAM_ADDRESS,
  NoJupiterRouteError,
  minimumOut,
  type JupiterClient,
  type MintInfo,
  type SolanaClients,
} from "@hilo/chain";
import { HiloError } from "@hilo/engine";
import {
  SolanaAddressSchema,
  type SolanaAddress,
  type SolanaChainKey,
  type SolanaTokenRef,
} from "@hilo/graph";
import type { AddressesByLookupTableAddress, Instruction } from "@solana/kit";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  CLOSE_ACCOUNT_DISCRIMINATOR,
} from "@solana-program/token-2022";
import { isMint, networkName, solText, type MintToken } from "../runs/solana-words";
import type { SolanaPipeline, SolanaWalletOfIntent } from "../tx/solana-pipeline";
import { findLaunch, type Launch, type Launchpad, type MintSide } from "./launchpad";
import { onMainnet } from "../tx/mainnet-rules";

export interface RouteRequest {
  readonly chainKey: SolanaChainKey;
  readonly owner: SolanaWalletOfIntent;
  readonly pay: MintInfo;
  readonly get: MintInfo;
  /** Raw units to spend. */
  readonly amount: bigint;
  readonly slippagePct: number;
  /** Lamports in the wallet's wrapped SOL account, which some routes close. */
  readonly wrapped: bigint;
}

/** A token account the route opens for the wallet and leaves open. */
export interface PassingAccount {
  readonly token: SolanaTokenRef;
  readonly rent: bigint;
}

/** How a swap is done, quoted. */
export interface SwapRoute {
  readonly program: SolanaAddress;
  /** For the dialog and the history. */
  readonly text: string;
  readonly instructions: readonly Instruction[];
  readonly lookupTables?: AddressesByLookupTableAddress;
  readonly quoted: bigint;
  /** The least the program accepts. */
  readonly minOut: bigint;
  /** Deposits besides the one for the received token's account. */
  readonly rent: bigint;
  /** The part of `rent` for the wallet's accounts of tokens the route only passes through. */
  readonly passing?: readonly PassingAccount[];
  readonly unwraps: boolean;
}

/** Where a trade may go: the one side that is not SOL. */
interface Pair {
  readonly side: "buy" | "sell";
  readonly mint: MintSide;
}

function hasMint(info: MintInfo): info is MintSide {
  return isMint(info.token);
}

function againstSol({ pay, get }: RouteRequest): Pair | undefined {
  if (hasMint(pay)) {
    return hasMint(get) ? undefined : { side: "sell", mint: pay };
  }
  return hasMint(get) ? { side: "buy", mint: get } : undefined;
}

/**
 * Finds where a token trades now (ADR-0023 §4): on its launchpad's curve, on the exchange it
 * graduated to, or through Jupiter.
 */
export class SwapRouter {
  constructor(
    private readonly solana: SolanaClients,
    private readonly jupiter: JupiterClient,
    private readonly pipeline: Pick<SolanaPipeline, "preview">,
    private readonly launchpads: readonly Launchpad[],
  ) {}

  async route(request: RouteRequest): Promise<SwapRoute> {
    const { chainKey, pay, get } = request;
    if (onMainnet(chainKey)) {
      // Straight trades on a launchpad are off there (ADR-0028 §B5); Jupiter knows most curves.
      return this.#viaJupiter(request);
    }
    const launches = await Promise.all(
      [pay.token, get.token].map((token) => this.#launchOf(chainKey, token)),
    );
    const launch = launches.find((each) => each !== undefined);
    const pair = againstSol(request);
    const direct = launch?.status.direct === true ? pair : undefined;
    if (launch !== undefined && direct !== undefined && launch.status.phase === "curve") {
      return this.#direct(request, direct, launch, "curve");
    }
    try {
      return await this.#viaJupiter(request);
    } catch (error) {
      // Jupiter only knows mainnet, so not what was made or graduated on a fork or on devnet.
      if (launch === undefined || !notOnJupiter(error)) {
        throw error;
      }
      if (launch.status.phase === "graduated" && direct !== undefined) {
        return this.#direct(request, direct, launch, "graduated");
      }
      throw notTradable(launch);
    }
  }

  /** The launchpad a token is from and where it stands there, whatever its phase. */
  async launch(chainKey: SolanaChainKey, token: SolanaTokenRef): Promise<Launch | undefined> {
    return isMint(token) ? findLaunch(this.launchpads, chainKey, token.address) : undefined;
  }

  /** The launchpad a token is from, refusing one that is between its curve and its exchange. */
  async #launchOf(
    chainKey: SolanaChainKey,
    token: SolanaTokenRef,
  ): Promise<(Launch & { readonly token: MintToken }) | undefined> {
    if (!isMint(token)) {
      return undefined;
    }
    const found = await findLaunch(this.launchpads, chainKey, token.address);
    if (found?.status.phase === "graduating") {
      throw new HiloError(
        "node-failed",
        `${token.symbol} is moving from ${found.launchpad.title} to its exchange, so it cannot be traded right now. Try again in a minute${chainKey === "solana-fork" ? ", or on this fork, where nobody else moves it, use a Graduate Token block" : ""}.`,
      );
    }
    return found === undefined ? undefined : { ...found, token };
  }

  async #direct(
    { chainKey, owner, amount, slippagePct, wrapped }: RouteRequest,
    { side, mint }: Pair,
    { launchpad, status }: Launch,
    where: "curve" | "graduated",
  ): Promise<SwapRoute> {
    const request = { chainKey, owner: owner.address, side, mint, amount } as const;
    // The quote is what a simulation of the trade brings in, with every fee taken out.
    const trial = await launchpad.trade({ ...request, minOut: 1n }, where);
    const { instructions } = trial;
    const changes = await this.pipeline.preview({ chainKey, wallet: owner, instructions });
    const quoted =
      side === "buy"
        ? (changes.tokens.get(mint.token.address)?.raw ?? 0n)
        : changes.sol + trial.rent - (trial.unwraps ? wrapped : 0n);
    if (quoted <= 0n) {
      throw new HiloError(
        "bad-value",
        side === "buy"
          ? `${solText(chainKey, amount)} is too little to buy any ${mint.token.symbol}.`
          : `This much ${mint.token.symbol} is worth less than the cost of selling it.`,
      );
    }
    const minOut = minimumOut(quoted, slippagePct);
    return {
      ...(await launchpad.trade({ ...request, minOut }, where)),
      quoted,
      minOut,
      text:
        where === "curve"
          ? `${launchpad.title} bonding curve (${status.progressPct.toFixed(0)} % of the way to graduation)`
          : `${launchpad.exchange}, directly (graduated from ${launchpad.title})`,
    };
  }

  async #viaJupiter(request: RouteRequest): Promise<SwapRoute> {
    const { chainKey, owner, pay, get, amount, slippagePct } = request;
    this.#requireJupiter(chainKey);
    await this.solana.requireProgram(chainKey, "Jupiter", JUPITER_PROGRAM_ADDRESS);
    const swap = await this.jupiter.build({
      taker: owner.address,
      input: pay.token,
      output: get.token,
      amount,
      slippageBps: Math.round(slippagePct * 100),
    });
    const passing = await this.#passing(request, swap.instructions);
    return {
      program: JUPITER_PROGRAM_ADDRESS,
      text: `Jupiter: ${swap.route}`,
      instructions: swap.instructions,
      lookupTables: swap.lookupTables,
      quoted: swap.quoted,
      minOut: minimumOut(swap.quoted, slippagePct),
      rent: passing.reduce((sum, { rent }) => sum + rent, 0n),
      passing,
      // Jupiter closes it after a swap with SOL on either side.
      unwraps: againstSol(request) !== undefined,
    };
  }

  /**
   * The wallet's accounts a route opens for tokens in the middle of it (SOL → X → USDC opens one
   * for X). Jupiter leaves them open, so their rent leaves the wallet and has to be declared.
   */
  async #passing(
    { chainKey, owner, get }: RouteRequest,
    instructions: readonly Instruction[],
  ): Promise<PassingAccount[]> {
    const closed = new Set(
      instructions
        .filter(
          ({ programAddress, data }) =>
            programAddress !== ASSOCIATED_TOKEN_PROGRAM_ADDRESS &&
            data?.length === 1 &&
            data[0] === CLOSE_ACCOUNT_DISCRIMINATOR,
        )
        .map(({ accounts }) => accounts?.[0]?.address),
    );
    const opened = new Map<string, string>();
    for (const { programAddress, accounts = [] } of instructions) {
      // Create and CreateIdempotent: payer, account, owner, mint.
      const [, account, holder, mint] = accounts;
      if (
        programAddress === ASSOCIATED_TOKEN_PROGRAM_ADDRESS &&
        account !== undefined &&
        mint !== undefined &&
        holder?.address === (owner.address as string) &&
        mint.address !== (get.token.address as string) &&
        !closed.has(account.address)
      ) {
        opened.set(account.address, mint.address);
      }
    }
    const found = await Promise.all(
      [...opened].map(async ([account, mint]) => {
        if (await this.solana.accountExists(chainKey, account)) {
          return [];
        }
        const info = await this.solana.describeToken(chainKey, SolanaAddressSchema.parse(mint));
        const rent = await this.solana.rentExemption(chainKey, info.accountSize);
        return [{ token: info.token, rent }];
      }),
    );
    return found.flat();
  }

  #requireJupiter(chainKey: SolanaChainKey): void {
    if (!this.solana.config(chainKey).swaps) {
      throw new NoJupiterHereError(chainKey);
    }
  }
}

class NoJupiterHereError extends HiloError {
  constructor(chainKey: SolanaChainKey) {
    super(
      "bad-value",
      `On ${networkName(chainKey)} only launchpad tokens can be traded and priced, against SOL: Jupiter works with mainnet's pools only. Use the local Solana fork for other tokens.`,
    );
  }
}

function notOnJupiter(error: unknown): boolean {
  return error instanceof NoJupiterRouteError || error instanceof NoJupiterHereError;
}

function notTradable(launch: Launch & { readonly token: MintToken }): HiloError {
  const { launchpad, status, token } = launch;
  return new HiloError(
    "bad-value",
    status.direct
      ? `Jupiter does not know ${token.symbol} yet, and Hilo can only trade tokens of ${launchpad.title} directly against SOL. Use SOL as the other token.`
      : `Jupiter does not know ${token.symbol}, and Hilo cannot trade it on ${status.phase === "graduated" ? launchpad.exchange : launchpad.title} directly. A token that just graduated may take a few minutes to appear; one graduated on a fork or on devnet never will.`,
  );
}
