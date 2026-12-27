import {
  amountOf,
  chainKeyOf,
  nativeToken,
  parseAmount,
  tokenKey,
  type Amount,
  type AnyAddress,
  type ChainRef,
  type SolanaAddress,
  type SolanaTokenRef,
  type TokenRef,
} from "@hilo/graph";
import type { CreateTokenRequest, TokenAuthority } from "../capabilities";
import type { TokenStatus } from "../capabilities";
import { HiloError } from "../errors";
import { fakeBase58 } from "./fake-hex";

type Holders = Map<TokenAuthority, AnyAddress>;

/** A simulated launchpad curve: it sells this many tokens for this many SOL, at a flat price. */
export const SIMULATED_CURVE = { tokens: 793_100_000n, sol: 85n } as const;
const CURVE_LAMPORTS = SIMULATED_CURVE.sol * 1_000_000_000n;

function lamportsOf(sol: string): bigint {
  return parseAmount(sol, nativeToken("solana-fork")).raw;
}

interface Launch {
  readonly launchpad: string;
  /** Lamports that sell the curve out. */
  readonly goal: bigint;
  raised: bigint;
  graduated: boolean;
}

/** Tokens made during a simulation, and who holds which power over them. */
export class SimulatedTokens {
  readonly #holders = new Map<string, Holders>();
  readonly #launches = new Map<string, Launch>();
  #count = 0;

  /** The token a creation makes, and what the creator starts with. */
  plan(request: CreateTokenRequest): { readonly token: TokenRef; readonly supply: Amount } {
    const { options } = request;
    const token = this.#named(
      request,
      options.provider === "native"
        ? { decimals: options.decimals, program: options.standard }
        : { decimals: 6, program: "token-2022" },
    );
    const supply =
      options.provider === "native"
        ? parseAmount(options.supply, token)
        : amountOf(
            ((options.firstBuy?.raw ?? 0n) * SIMULATED_CURVE.tokens * 1_000_000n) / CURVE_LAMPORTS,
            token,
          );
    return { token, supply };
  }

  #named(
    request: CreateTokenRequest,
    kind: Pick<SolanaTokenRef, "decimals" | "program">,
  ): SolanaTokenRef {
    const { chain } = request;
    const name = request.name.trim();
    const symbol = request.symbol.trim();
    if (name === "" || symbol === "") {
      throw new HiloError("bad-value", "The token needs a name and a symbol.");
    }
    if (chain.family !== "solana") {
      throw new HiloError(
        "bad-value",
        `Tokens can only be created on Solana, not on ${chain.key}.`,
      );
    }
    this.#count += 1;
    return {
      family: "solana",
      chain: chain.key,
      address: fakeBase58(`mint:${symbol}:${String(this.#count)}`, 32) as SolanaAddress,
      symbol,
      ...kind,
    };
  }

  launched(token: TokenRef, options: CreateTokenRequest["options"]): void {
    const meteora = options.provider === "meteora";
    this.#holders.set(tokenKey(token), new Map());
    this.#launches.set(tokenKey(token), {
      launchpad: meteora ? "Meteora" : "pump.fun",
      goal: meteora && options.config === "" ? lamportsOf(options.graduateAt) : CURVE_LAMPORTS,
      raised: 0n,
      graduated: false,
    });
  }

  status(token: TokenRef): TokenStatus {
    const launch = this.#launches.get(tokenKey(token));
    if (launch === undefined) {
      return { launchpad: "", phase: "none", progressPct: 0 };
    }
    const full = launch.raised >= launch.goal;
    return {
      launchpad: launch.launchpad,
      phase: launch.graduated ? "graduated" : full ? "graduating" : "curve",
      progressPct:
        launch.graduated || full ? 100 : Number((launch.raised * 10_000n) / launch.goal) / 100,
    };
  }

  /** Throws while a token is between its curve and its exchange. */
  requireTradable(token: TokenRef): void {
    if (this.status(token).phase === "graduating") {
      throw new HiloError(
        "node-failed",
        `${token.symbol} is moving to its exchange, so it cannot be traded right now. Use a Graduate Token block.`,
      );
    }
  }

  /** Moves a token's curve: buying it with SOL fills the curve, selling empties it. */
  traded(spend: Amount, received: Amount): void {
    const bought = this.#launches.get(tokenKey(received.token));
    const sold = this.#launches.get(tokenKey(spend.token));
    if (bought !== undefined && spend.token.address === "native") {
      bought.raised += spend.raw;
    }
    if (sold !== undefined && received.token.address === "native") {
      sold.raised = sold.raised > received.raw ? sold.raised - received.raw : 0n;
    }
  }

  graduate(token: TokenRef): void {
    const launch = this.#launches.get(tokenKey(token));
    const { phase } = this.status(token);
    if (launch === undefined || phase !== "graduating") {
      throw new HiloError(
        "bad-value",
        phase === "none"
          ? `${token.symbol} is not from a launchpad Hilo knows.`
          : phase === "graduated"
            ? `${token.symbol} already graduated.`
            : `${token.symbol} cannot graduate yet: its curve has not sold out.`,
      );
    }
    launch.graduated = true;
  }

  created(token: TokenRef, owner: AnyAddress, revoke: readonly TokenAuthority[]): void {
    const kept = (["mint", "freeze", "metadata"] as const).filter((kind) => !revoke.includes(kind));
    this.#holders.set(tokenKey(token), new Map(kept.map((kind) => [kind, owner])));
  }

  /** Throws unless the wallet holds the power. A token made elsewhere is taken to be theirs. */
  require(token: TokenRef, kind: TokenAuthority, wallet: AnyAddress): void {
    const holders = this.#holders.get(tokenKey(token));
    if (holders !== undefined && holders.get(kind) !== wallet) {
      throw new HiloError(
        "bad-value",
        holders.has(kind)
          ? `This wallet does not hold the ${kind} authority of ${token.symbol}.`
          : `${token.symbol} has no ${kind} authority (already revoked, or never had one).`,
      );
    }
  }

  revoke(token: TokenRef, kinds: readonly TokenAuthority[]): void {
    const key = tokenKey(token);
    const holders: Holders = this.#holders.get(key) ?? new Map<TokenAuthority, AnyAddress>();
    for (const kind of kinds) {
      holders.delete(kind);
    }
    this.#holders.set(key, holders);
  }

  /** Which of these powers someone still holds. Unknown tokens have them all. */
  held(token: TokenRef, kinds: readonly TokenAuthority[]): TokenAuthority[] {
    const holders = this.#holders.get(tokenKey(token));
    return kinds.filter((kind) => holders === undefined || holders.has(kind));
  }
}

export function assertSolanaToken(token: TokenRef, chain: ChainRef): void {
  if (token.family !== "solana" || token.address === "native" || chainKeyOf(token) !== chain.key) {
    throw new HiloError("bad-value", `${token.symbol} is not a token of ${chain.key}.`);
  }
}
