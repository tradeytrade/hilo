import type { CreateTokenRequest } from "@hilo/engine";
import type { SolanaAddress, SolanaChainKey } from "@hilo/graph";
import type { Origin } from "../tx/pipeline";
import type { SolanaCreation, SolanaWalletOfIntent } from "../tx/solana-pipeline";

export type ProviderId = CreateTokenRequest["options"]["provider"];
export type ProviderOptions<Id extends ProviderId = ProviderId> = Extract<
  CreateTokenRequest["options"],
  { readonly provider: Id }
>;

/** One token to create, checked and with its metadata file already settled. */
export interface CreatePlanRequest<Id extends ProviderId = ProviderId> {
  readonly chainKey: SolanaChainKey;
  readonly wallet: SolanaWalletOfIntent;
  /** The new token's address. */
  readonly mint: SolanaAddress;
  readonly name: string;
  readonly symbol: string;
  readonly uri: string;
  readonly options: ProviderOptions<Id>;
}

export type PrepareRequest<Id extends ProviderId = ProviderId> = Pick<
  CreatePlanRequest<Id>,
  "chainKey" | "wallet" | "options"
> & {
  /** Of the step, for a transaction of its own. */
  readonly origin: Origin;
};

/**
 * A way to make tokens (ADR-0023 §1). Providers only plan: they return instructions and what the
 * dialog says, and `SolanaPipeline` stays the one path that simulates, confirms, signs and sends.
 */
export interface TokenProvider<Id extends ProviderId = ProviderId> {
  readonly id: Id;
  /** Longest name and symbol, in UTF-8 bytes. */
  readonly limits: { readonly name: number; readonly symbol: number };
  /** The program that creates the token, for the history. */
  programFor(options: ProviderOptions<Id>): SolanaAddress;
  /**
   * Whatever must be on the chain first, as its own transaction. Not called when a resumed step
   * already signed its creation.
   */
  prepare?(request: PrepareRequest<Id>): Promise<void>;
  createToken(request: CreatePlanRequest<Id>): Promise<SolanaCreation>;
}
