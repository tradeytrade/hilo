import type { SolanaAddress, SolanaTokenRef } from "@hilo/graph";
import {
  AccountRole,
  address,
  getBase64Encoder,
  isAddress,
  type Address,
  type AddressesByLookupTableAddress,
  type Instruction,
} from "@solana/kit";
import { COMPUTE_BUDGET_PROGRAM_ADDRESS } from "@solana-program/compute-budget";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import {
  ASSOCIATED_TOKEN_PROGRAM_ADDRESS,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import { z } from "zod";
import { ChainError } from "../errors";
import { JUPITER_PROGRAM_ADDRESS, WRAPPED_SOL_MINT } from "./programs";

/** Jupiter Swap API V2: https://developers.jup.ag/docs/api-reference/swap/build.md */
const BUILD_URL = "https://api.jup.ag/swap/v2/build";
/**
 * Price API V3, up to 50 mints a request: https://developers.jup.ag/docs/price (read on
 * 2026-12-21). A token without a reliable price is left out of the answer.
 */
const PRICE_URL = "https://api.jup.ag/price/v3";
const PRICE_IDS_MAX = 50;

/**
 * Jupiter's answers for a pair it cannot route: "No routes found", and since December 2026 "Not
 * tradable" for a mint it does not know (a fresh launchpad token, or one only on the fork).
 */
const NO_ROUTE = new Set(["No routes found", "Not tradable"]);
/** A 429 says when the window resets; Hilo waits that long, but no longer than this. */
const MAX_RESET_WAIT_MS = 20_000;
const TIMEOUT_MS = 15_000;
/** Keyless access allows one request every two seconds; a free API key, one a second. */
const KEYLESS_INTERVAL_MS = 2_100;
const KEY_INTERVAL_MS = 1_050;
/** Room in the 1232 bytes of a transaction for the compute budget Hilo adds. */
const MAX_BYTES = 1_150;

/**
 * Venues whose prices live in on-chain accounts. On a fork, market makers that reprice every slot
 * are frozen, so routes through them fail (ADR-0022 §6).
 */
export const FORK_VENUES = ["Whirlpool", "Meteora DLMM", "Raydium", "Raydium CLMM"] as const;

/**
 * What a fork asks for first. Raydium CLMM has many small pools that move within seconds, so the
 * fork's copy often disagrees with Jupiter's quote: it is used only when nothing else has a route.
 */
const STEADY_VENUES = FORK_VENUES.filter((venue) => venue !== "Raydium CLMM");

/**
 * A price needs no wallet, but Jupiter requires an address. The System program's says nothing about
 * the user.
 */
const NOBODY = SYSTEM_PROGRAM_ADDRESS as string as SolanaAddress;

const AddressText = z.string().refine(isAddress, "not a Solana address");
const RawAmount = z.string().regex(/^\d{1,20}$/);
const ApiInstruction = z.object({
  programId: AddressText,
  accounts: z.array(
    z.object({ pubkey: AddressText, isSigner: z.boolean(), isWritable: z.boolean() }),
  ),
  data: z.base64(),
});
const BuildResponse = z.object({
  inputMint: AddressText,
  outputMint: AddressText,
  inAmount: RawAmount,
  outAmount: RawAmount,
  /** The least the swap may give, which its instruction enforces. */
  otherAmountThreshold: RawAmount.nullish(),
  routePlan: z.array(z.object({ swapInfo: z.object({ label: z.string().max(60).optional() }) })),
  setupInstructions: z.array(ApiInstruction),
  swapInstruction: ApiInstruction,
  cleanupInstruction: ApiInstruction.nullish(),
  otherInstructions: z.array(ApiInstruction),
  addressesByLookupTableAddress: z.record(AddressText, z.array(AddressText)).nullish(),
});

/** Jupiter knows no way to trade this pair, as for a token made on the fork. */
export class NoJupiterRouteError extends ChainError {}

/** Jupiter is limiting requests even after Hilo waited for its window: worth trying again later. */
export class JupiterLimitedError extends ChainError {}

/** A US dollar price as Jupiter wrote it: exact decimal text, never a rounded float. */
export interface UsdPrice {
  readonly usd: string;
  /** The Solana block it was computed at, if given. */
  readonly block: number | undefined;
}

/** Keeps each number's text as written, so 0.000001234 stays exact (JSON.parse with source). */
function parseExact(text: string): unknown {
  type Reviver = (key: string, value: unknown, context?: { source?: string }) => unknown;
  const reviver: Reviver = (_key, value, context) =>
    typeof value === "number" && context?.source !== undefined ? context.source : value;
  return JSON.parse(text, reviver as Parameters<typeof JSON.parse>[1]);
}

const DECIMAL = /^\d+(\.\d+)?(e[-+]?\d+)?$/i;
const PriceAnswer = z.record(
  z.string(),
  z.object({
    usdPrice: z.string().regex(DECIMAL),
    blockId: z.string().regex(/^\d+$/).nullish(),
  }),
);

export interface JupiterRequest {
  readonly taker?: SolanaAddress;
  readonly input: SolanaTokenRef;
  readonly output: SolanaTokenRef;
  readonly amount: bigint;
  readonly slippageBps: number;
}

export interface JupiterSwap {
  readonly quoted: bigint;
  /** "Raydium CLMM + Whirlpool". */
  readonly route: string;
  readonly instructions: readonly Instruction[];
  readonly lookupTables: AddressesByLookupTableAddress;
}

function mintOf(token: SolanaTokenRef): string {
  return token.address === "native" ? WRAPPED_SOL_MINT : token.address;
}

type Leading = ReadonlySet<number | undefined>;
/** Token program instructions a swap may use beside Jupiter's own: CloseAccount and SyncNative. */
const TOKEN_INSTRUCTIONS: Leading = new Set([9, 17]);
/** System: Transfer only, to wrap SOL. Assign would hand the wallet's account to a program. */
const SYSTEM_INSTRUCTIONS: Leading = new Set([2]);
/** Associated token accounts: Create (without data too) and CreateIdempotent. */
const ACCOUNT_INSTRUCTIONS: Leading = new Set([undefined, 0, 1]);

/**
 * Whether an instruction may be part of a swap. A token approval or a change of owner would not
 * show up as a balance change in the simulation, so only what a swap needs is let through.
 */
export function isSwapInstruction(
  instruction: Pick<Instruction, "programAddress" | "data">,
): boolean {
  const first = instruction.data?.[0];
  switch (instruction.programAddress as string) {
    case JUPITER_PROGRAM_ADDRESS:
      return true;
    case SYSTEM_PROGRAM_ADDRESS:
      return SYSTEM_INSTRUCTIONS.has(first);
    case ASSOCIATED_TOKEN_PROGRAM_ADDRESS:
      return ACCOUNT_INSTRUCTIONS.has(first);
    case TOKEN_PROGRAM_ADDRESS:
    case TOKEN_2022_PROGRAM_ADDRESS:
      return TOKEN_INSTRUCTIONS.has(first);
    default:
      return false;
  }
}

/** Turns an instruction from the API into Kit's, or refuses it: the answer is from the network. */
function toInstruction(raw: z.infer<typeof ApiInstruction>): Instruction {
  const programAddress = address(raw.programId);
  const data = getBase64Encoder().encode(raw.data);
  if (!isSwapInstruction({ programAddress, data })) {
    throw new ChainError(
      `Jupiter's answer contains an instruction Hilo does not expect in a swap (program ${programAddress}), so it was refused.`,
    );
  }
  return {
    programAddress,
    accounts: raw.accounts.map(({ pubkey, isSigner, isWritable }) => ({
      address: address(pubkey),
      role: isSigner
        ? isWritable
          ? AccountRole.WRITABLE_SIGNER
          : AccountRole.READONLY_SIGNER
        : isWritable
          ? AccountRole.WRITABLE
          : AccountRole.READONLY,
    })),
    data,
  };
}

/** Quotes and swap instructions from Jupiter. It only builds: Hilo's pipeline signs and sends. */
export class JupiterClient {
  readonly #key: string | undefined;
  readonly #fetch: typeof fetch;
  readonly #interval: number;
  #next = 0;

  constructor(
    env: Readonly<Record<string, string | undefined>>,
    options: { readonly fetch?: typeof fetch; readonly intervalMs?: number } = {},
  ) {
    const key = env.JUPITER_API_KEY?.trim();
    this.#key = key === "" ? undefined : key;
    this.#fetch = options.fetch ?? fetch;
    this.#interval =
      options.intervalMs ?? (this.#key === undefined ? KEYLESS_INTERVAL_MS : KEY_INTERVAL_MS);
  }

  /** What `amount` of one token buys of another now. Sends no wallet address. */
  async quote(request: Omit<JupiterRequest, "taker" | "slippageBps">): Promise<bigint> {
    return (await this.build({ ...request, slippageBps: 50 })).quoted;
  }

  /**
   * US dollar prices of several mints, in one request per 50. A mint Jupiter has no reliable price
   * for is missing from the map.
   */
  async usdPrices(mints: readonly string[]): Promise<Map<string, UsdPrice>> {
    const found = new Map<string, UsdPrice>();
    const unique = [...new Set(mints)];
    for (let i = 0; i < unique.length; i += PRICE_IDS_MAX) {
      const url = new URL(PRICE_URL);
      url.search = new URLSearchParams({
        ids: unique.slice(i, i + PRICE_IDS_MAX).join(","),
      }).toString();
      const parsed = PriceAnswer.safeParse(await this.#get(url, undefined, undefined, true));
      if (!parsed.success) {
        throw new ChainError("Jupiter's price answer was not what Hilo expected. Try again.");
      }
      for (const [mint, { usdPrice, blockId }] of Object.entries(parsed.data)) {
        found.set(mint, {
          usd: usdPrice,
          block: blockId === undefined || blockId === null ? undefined : Number(blockId),
        });
      }
    }
    return found;
  }

  async build(request: JupiterRequest): Promise<JupiterSwap> {
    // Every venue on mainnet; on the fork, only those whose prices it can hold.
    if (request.input.chain !== "solana-fork") {
      return this.#build(request);
    }
    try {
      return await this.#build(request, STEADY_VENUES);
    } catch (error) {
      if (!(error instanceof NoJupiterRouteError)) {
        throw error;
      }
      return this.#build(request, FORK_VENUES);
    }
  }

  async #build(request: JupiterRequest, venues?: readonly string[]): Promise<JupiterSwap> {
    const { input, output, amount, slippageBps } = request;
    const url = new URL(BUILD_URL);
    url.search = new URLSearchParams({
      inputMint: mintOf(input),
      outputMint: mintOf(output),
      amount: amount.toString(),
      slippageBps: String(slippageBps),
      taker: request.taker ?? NOBODY,
      ...(venues === undefined ? {} : { dexes: venues.join(",") }),
      // A split decided on chain could use more compute than the simulation measured.
      dynamicSwap: "false",
      maxBytes: String(MAX_BYTES),
    }).toString();
    const parsed = BuildResponse.safeParse(await this.#get(url, input, output));
    if (
      !parsed.success ||
      parsed.data.inputMint !== mintOf(input) ||
      parsed.data.outputMint !== mintOf(output) ||
      parsed.data.inAmount !== amount.toString() ||
      parsed.data.swapInstruction.programId !== (JUPITER_PROGRAM_ADDRESS as string)
    ) {
      throw new ChainError("Jupiter's answer does not match the swap Hilo asked for. Try again.");
    }
    const { data } = parsed;
    const least = (BigInt(data.outAmount) * BigInt(10_000 - slippageBps)) / 10_000n;
    if (
      data.otherAmountThreshold !== null &&
      data.otherAmountThreshold !== undefined &&
      BigInt(data.otherAmountThreshold) < least
    ) {
      throw new ChainError(
        "Jupiter's swap allows more slippage than Hilo asked for, so it was not used. Try again.",
      );
    }
    const labels = data.routePlan.map(({ swapInfo }) => swapInfo.label ?? "unnamed pool");
    const instructions = [
      ...data.setupInstructions,
      data.swapInstruction,
      ...(data.cleanupInstruction ? [data.cleanupInstruction] : []),
      ...data.otherInstructions,
    ].filter(({ programId }) => programId !== COMPUTE_BUDGET_PROGRAM_ADDRESS);
    return {
      quoted: BigInt(data.outAmount),
      route: [...new Set(labels)].join(" + "),
      instructions: instructions.map(toInstruction),
      lookupTables: Object.fromEntries(
        Object.entries(data.addressesByLookupTableAddress ?? {}).map(([table, entries]) => [
          address(table),
          entries.map((entry): Address => address(entry)),
        ]),
      ),
    };
  }

  async #get(
    url: URL,
    input: SolanaTokenRef | undefined,
    output: SolanaTokenRef | undefined,
    exact = false,
  ): Promise<unknown> {
    for (let attempt = 0; ; attempt += 1) {
      await this.#turn();
      let response: Response;
      try {
        response = await this.#fetch(url, {
          headers: this.#key === undefined ? {} : { "x-api-key": this.#key },
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw new ChainError("Cannot reach Jupiter for a quote. Check the internet connection.");
      }
      if (response.status === 429) {
        // The window is 60 seconds and slides: waiting until it says it resets is what works.
        const reset = Number(response.headers.get("x-ratelimit-reset"));
        const wait = Number.isFinite(reset) && reset > 0 ? reset * 1_000 - Date.now() : 2_000;
        if (attempt < 2 && wait <= MAX_RESET_WAIT_MS) {
          this.#next = Math.max(this.#next, Date.now() + Math.max(wait, 0) + 100);
          continue;
        }
        throw new JupiterLimitedError(
          this.#key === undefined
            ? "Jupiter is limiting requests (30 a minute without a key). Hilo will try again; a free JUPITER_API_KEY in .env doubles the limit."
            : "Jupiter is limiting requests for your JUPITER_API_KEY (its plan's limit per minute). Hilo will try again.",
        );
      }
      const text = await response.text().catch(() => "");
      let body: unknown;
      try {
        body = exact ? parseExact(text) : JSON.parse(text);
      } catch {
        body = undefined;
      }
      if (response.ok) {
        return body;
      }
      const said = z.object({ error: z.string() }).safeParse(body);
      if (said.success && NO_ROUTE.has(said.data.error) && input && output) {
        throw new NoJupiterRouteError(
          `Jupiter found no way to swap ${input.symbol} for ${output.symbol}${input.chain === "solana-fork" ? ` on the venues a fork can use (${FORK_VENUES.join(", ")})` : ""}.`,
        );
      }
      const reason = said.success ? `: ${said.data.error.slice(0, 120)}` : "";
      throw new ChainError(
        `Jupiter refused the request (${String(response.status)}${reason}). Try again.`,
      );
    }
  }

  /** Spaces requests out, in order, to stay under the rate limit. */
  async #turn(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.#next);
    this.#next = at + this.#interval;
    if (at > now) {
      await new Promise((resolve) => setTimeout(resolve, at - now));
    }
  }
}
