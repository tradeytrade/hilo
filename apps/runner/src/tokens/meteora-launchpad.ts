import {
  DBC_PROGRAM_ADDRESS,
  dbcGraduate,
  dbcPoolAddress,
  dbcTrade,
  decodeDbcConfig,
  decodeDbcPool,
  type DbcConfig,
  type DbcPool,
  type SolanaClients,
} from "@hilo/chain";
import { HiloError } from "@hilo/engine";
import type { SolanaAddress, SolanaChainKey } from "@hilo/graph";
import type { TxStore } from "../tx/tx-store";
import type { Launchpad, LaunchPlan, LaunchStatus, LaunchTrade } from "./launchpad";

const DBC = DBC_PROGRAM_ADDRESS as string as SolanaAddress;

/** Where the journal keeps the configuration a token was created with. */
export const DBC_CONFIG_META = "dbcConfig";

interface Market {
  readonly configAddress: SolanaAddress;
  readonly config: DbcConfig;
  readonly pool: DbcPool;
}

/**
 * Meteora's Dynamic Bonding Curve, whose tokens graduate to DAMM v2. A token's pool can only be
 * found with its configuration, so this knows the tokens this Hilo created (ADR-0023 §4).
 */
export class MeteoraLaunchpad implements Launchpad {
  readonly title = "Meteora";
  readonly exchange = "Meteora DAMM v2";
  /** The NFT that stands for the new pool's liquidity. */
  readonly graduationCreates = true;

  constructor(
    private readonly solana: SolanaClients,
    private readonly journal: Pick<TxStore, "creationOf">,
  ) {}

  async status(chainKey: SolanaChainKey, mint: SolanaAddress): Promise<LaunchStatus | undefined> {
    const market = await this.#market(chainKey, mint);
    if (market === undefined) {
      return undefined;
    }
    const { config, pool } = market;
    if (pool.graduated) {
      return { phase: "graduated", progressPct: 100, direct: false, lamportsPerToken: undefined };
    }
    if (pool.complete || pool.raised >= config.threshold) {
      return { phase: "graduating", progressPct: 100, direct: false, lamportsPerToken: undefined };
    }
    return {
      phase: "curve",
      progressPct: Number((pool.raised * 10_000n) / config.threshold) / 100,
      direct: true,
      lamportsPerToken: (pool.sqrtPrice ** 2n * 10n ** BigInt(config.decimals)) >> 128n,
    };
  }

  async trade({
    chainKey,
    owner,
    side,
    mint: { token },
    amount,
    minOut,
  }: LaunchTrade): Promise<LaunchPlan> {
    const { configAddress } = await this.#require(chainKey, token.address);
    return {
      program: DBC,
      instructions: await dbcTrade({
        side,
        config: configAddress,
        mint: token.address,
        user: owner,
        amount,
        minOut,
      }),
      rent: 0n,
      unwraps: true,
    };
  }

  async graduate({
    chainKey,
    owner,
    token,
    account,
  }: Parameters<Launchpad["graduate"]>[0]): Promise<Pick<LaunchPlan, "program" | "instructions">> {
    const { configAddress, config } = await this.#require(chainKey, token.address);
    if (account === undefined || !config.onePosition || !config.toDammV2) {
      throw new HiloError(
        "bad-value",
        `Hilo cannot graduate ${token.symbol}: its configuration splits the liquidity or uses Meteora's older exchange. Meteora's own service does it on real networks.`,
      );
    }
    return {
      program: DBC,
      instructions: [
        await dbcGraduate({
          configAddress,
          config,
          mint: token.address,
          user: owner,
          position: account,
        }),
      ],
    };
  }

  async #require(chainKey: SolanaChainKey, mint: SolanaAddress): Promise<Market> {
    const market = await this.#market(chainKey, mint);
    if (market === undefined) {
      throw new HiloError("node-failed", "Could not read this token's curve on Meteora.");
    }
    return market;
  }

  async #market(chainKey: SolanaChainKey, mint: SolanaAddress): Promise<Market | undefined> {
    const configAddress = this.journal.creationOf(chainKey, mint)?.summary.meta?.[DBC_CONFIG_META];
    if (configAddress === undefined) {
      return undefined;
    }
    const [configAccount, poolAccount] = await this.solana.accounts(chainKey, [
      configAddress,
      await dbcPoolAddress(configAddress, mint),
    ]);
    const config = configAccount?.owner === DBC ? decodeDbcConfig(configAccount.data) : undefined;
    const pool = poolAccount?.owner === DBC ? decodeDbcPool(poolAccount.data) : undefined;
    return config === undefined || pool === undefined
      ? undefined
      : { configAddress: configAddress as SolanaAddress, config, pool };
  }
}
