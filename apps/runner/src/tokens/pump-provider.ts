import {
  PUMP_DECIMALS,
  PUMP_PROGRAM_ADDRESS,
  pumpCreate,
  pumpCurveTrade,
  type SolanaClients,
} from "@hilo/chain";
import { HiloError } from "@hilo/engine";
import type { SolanaAddress } from "@hilo/graph";
import type { SolanaCreation, SolanaPipeline } from "../tx/solana-pipeline";
import { planLaunch } from "./first-buy";
import type { CreatePlanRequest, TokenProvider } from "./provider";
import { readPumpGlobal } from "./pump-launchpad";

/** Creates coins on pump.fun's bonding curve, with the creator's first buy if wanted. */
export class PumpProvider implements TokenProvider<"pumpfun"> {
  readonly id = "pumpfun";
  /** Source: pump-public-docs, docs/instructions/COIN_CREATION.md. */
  readonly limits = { name: 32, symbol: 13 };

  constructor(
    private readonly solana: SolanaClients,
    private readonly pipeline: Pick<SolanaPipeline, "preview">,
  ) {}

  programFor(): SolanaAddress {
    return PUMP_PROGRAM_ADDRESS as string as SolanaAddress;
  }

  async createToken(request: CreatePlanRequest<"pumpfun">): Promise<SolanaCreation> {
    const { chainKey, wallet, mint, name, symbol, uri, options } = request;
    await this.solana.requireProgram(chainKey, "pump.fun", this.programFor());
    const [buybackRecipient] = (await readPumpGlobal(this.solana, chainKey)).buybackRecipients;
    if (buybackRecipient === undefined) {
      throw new HiloError("node-failed", "pump.fun names no fee recipient, so nothing was sent.");
    }
    const amount = options.firstBuy?.raw ?? 0n;
    const user = wallet.address;
    return planLaunch(this.pipeline, request, {
      title: "pump.fun",
      token: {
        family: "solana",
        chain: chainKey,
        address: mint,
        symbol,
        decimals: PUMP_DECIMALS,
        program: "token-2022",
      },
      supply: 1_000_000_000n * 10n ** BigInt(PUMP_DECIMALS),
      firstBuy: amount,
      create: await pumpCreate({ mint, user, name, symbol, uri }),
      buy: (minOut) =>
        pumpCurveTrade({
          side: "buy",
          mint,
          program: "token-2022",
          user,
          amount,
          minOut,
          buybackRecipient,
        }),
      lines: [],
    });
  }
}
