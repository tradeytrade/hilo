import type { ChainClients, V3Deployment } from "@hilo/chain";
import { HiloError, type SafetyReport } from "@hilo/engine";
import { networkOfChain, requireChain, type TokenRef } from "@hilo/graph";
import { evmToken } from "../runs/evm-values";
import { scoreToken, type NetworkCoin } from "./risk-score";
import { TokenSandbox } from "./token-sandbox";

/** A check that takes longer than this fails (it never passes by default). */
export const CHECK_TIMEOUT_MS = 120_000;

export type OpenSandbox = (
  sourceUrl: string,
  dex: V3Deployment,
) => Promise<Pick<TokenSandbox, "check" | "close">>;

/** The first line of an error, without the RPC URL (it may hold an API key). */
function plain(error: unknown, sourceUrl: string): string {
  const text = error instanceof Error ? error.message : String(error);
  return (text.split("\n")[0] ?? "").replaceAll(sourceUrl, "the network's RPC");
}

/**
 * The Token Safety Check in the runner. Each check runs on its own throwaway fork of the network,
 * one at a time (each fork is a process). Anything that goes wrong is an error, never a pass.
 */
export class TokenSafety {
  #queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly chains: ChainClients,
    private readonly open: OpenSandbox = (url, dex) => TokenSandbox.open(url, dex),
  ) {}

  check(token: TokenRef, signal: AbortSignal): Promise<SafetyReport> {
    const next = this.#queue.then(() => this.#check(token, signal));
    this.#queue = next.catch(() => undefined);
    return next;
  }

  async #check(scriptToken: TokenRef, signal: AbortSignal): Promise<SafetyReport> {
    const token = evmToken(scriptToken);
    if (signal.aborted) {
      throw new HiloError("node-failed", "The run was stopped during the safety check.");
    }
    if (token.address === "native") {
      return {
        riskScore: 0,
        sellable: true,
        buyTaxPct: 0,
        sellTaxPct: 0,
        blocking: [],
        adminControls: [],
        warnings: [],
      };
    }
    const key = this.chains.keyOf(token.chainId);
    // From the chain, never from the script (R1): a script cannot pass a fake symbol.
    const verified = await this.chains.tokenInfo(key, token.address);
    const coin: NetworkCoin = {
      symbol: requireChain(key).nativeSymbol,
      scale: networkOfChain(key)?.coinScale ?? 1,
    };
    const dex = await this.chains.dex(key);
    const source = await this.chains.sandboxSource(key);
    const sandbox = await this.open(source, dex).catch((error: unknown) => {
      throw new HiloError(
        "node-failed",
        `Could not start a private fork for the safety check: ${plain(error, source)}`,
      );
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopped = new Promise<never>((_resolve, reject) => {
      const stop = (message: string): void => {
        reject(new HiloError("node-failed", message));
      };
      timer = setTimeout(() => {
        stop(
          `The safety check of ${verified.symbol} took longer than ${String(CHECK_TIMEOUT_MS / 1000)} s, so it counts as failed.`,
        );
      }, CHECK_TIMEOUT_MS);
      signal.addEventListener(
        "abort",
        () => {
          stop("The run was stopped during the safety check.");
        },
        { once: true },
      );
    });
    // It may settle after the race is over; that is not an unhandled rejection.
    stopped.catch(() => undefined);
    try {
      const findings = await Promise.race([sandbox.check(token.address, coin), stopped]);
      return scoreToken(findings);
    } catch (error) {
      if (error instanceof HiloError) {
        throw error;
      }
      throw new HiloError(
        "node-failed",
        `The safety check of ${verified.symbol} could not finish: ${plain(error, source)}. It counts as failed; try again.`,
      );
    } finally {
      clearTimeout(timer);
      await sandbox.close();
    }
  }
}
