import {
  DBC_PRESET,
  DBC_PROGRAM_ADDRESS,
  dbcCreatePreset,
  dbcCreateToken,
  dbcTrade,
  decodeDbcConfig,
  type DbcConfig,
  type SolanaClients,
} from "@hilo/chain";
import { HiloError, type MeteoraTokenOptions } from "@hilo/engine";
import {
  SolanaAddressSchema,
  nativeToken,
  parseAmount,
  type SolanaAddress,
  type SolanaChainKey,
} from "@hilo/graph";
import type { HiloDatabase } from "../db/database";
import { getSetting, setSetting } from "../db/settings";
import { describeSpends, networkName, solText, walletLine } from "../runs/solana-words";
import type { SolanaCreation, SolanaPipeline, SolanaWalletOfIntent } from "../tx/solana-pipeline";
import { planLaunch } from "./first-buy";
import { DBC_CONFIG_META } from "./meteora-launchpad";
import type { CreatePlanRequest, PrepareRequest, TokenProvider } from "./provider";

const DBC = DBC_PROGRAM_ADDRESS as string as SolanaAddress;

type Wanted = Pick<CreatePlanRequest<"meteora">, "chainKey" | "wallet" | "options">;

/** Creates tokens on a Meteora Dynamic Bonding Curve, Hilo's simple one or any other for SOL. */
export class MeteoraProvider implements TokenProvider<"meteora"> {
  readonly id = "meteora";
  /** The same as a Token-2022 token made here: wallets and explorers expect them. */
  readonly limits = { name: 32, symbol: 10 };
  /** Two loops at once must not make the same configuration twice. */
  readonly #preparing = new Map<string, Promise<void>>();

  constructor(
    private readonly solana: SolanaClients,
    private readonly pipeline: SolanaPipeline,
    private readonly db: HiloDatabase,
  ) {}

  programFor(): SolanaAddress {
    return DBC;
  }

  /** Makes this wallet's own configuration for the wanted threshold, the first time. */
  async prepare(request: PrepareRequest<"meteora">): Promise<void> {
    await this.solana.requireProgram(request.chainKey, "Meteora DBC", DBC);
    if (request.options.config !== "") {
      return;
    }
    const key = settingOf(request);
    const others = this.#preparing.get(key) ?? Promise.resolve();
    const mine = others
      .catch(() => undefined)
      .then(async () => {
        const saved = getSetting(this.db, key);
        // A fork that was restarted no longer has it.
        if (saved === undefined || (await this.#read(request.chainKey, saved)) === undefined) {
          if (request.origin.bundle !== undefined) {
            throw new HiloError(
              "bad-value",
              "The first Meteora token with these settings needs a configuration, which takes a transaction of its own. Create one token outside the Bundle first, or paste a configuration.",
            );
          }
          setSetting(this.db, key, await this.#createPreset(request));
        }
      });
    this.#preparing.set(key, mine);
    await mine;
  }

  async createToken(request: CreatePlanRequest<"meteora">): Promise<SolanaCreation> {
    const { chainKey, wallet, mint, name, symbol, uri, options } = request;
    const { address, config } = await this.#config(request);
    const amount = options.firstBuy?.raw ?? 0n;
    const user = wallet.address;
    return planLaunch(this.pipeline, request, {
      title: "Meteora",
      token: {
        family: "solana",
        chain: chainKey,
        address: mint,
        symbol,
        decimals: config.decimals,
        program: "token-2022",
      },
      supply: config.supply,
      firstBuy: amount,
      create: await dbcCreateToken({ config: address, mint, user, name, symbol, uri }),
      buy: (minOut) => dbcTrade({ side: "buy", config: address, mint, user, amount, minOut }),
      lines: [
        ["Graduates", `At ${solText(chainKey, config.threshold)}, to Meteora DAMM v2`],
        [
          "Trading fee",
          `${String(Number(config.feeNumerator) / 10_000_000)} %, to ${
            (config.feeClaimer as string) === user ? "this wallet" : config.feeClaimer
          } and Meteora`,
        ],
        ["Configuration", address],
      ],
      meta: { [DBC_CONFIG_META]: address },
    });
  }

  /** The configuration to use, checked: it decides the token's supply, price and fees. */
  async #config(
    request: Wanted,
  ): Promise<{ readonly address: SolanaAddress; readonly config: DbcConfig }> {
    const { chainKey, options } = request;
    const { data: address } = SolanaAddressSchema.safeParse(
      options.config === "" ? getSetting(this.db, settingOf(request)) : options.config,
    );
    if (address === undefined) {
      throw new HiloError(
        "bad-value",
        "Configuration must be the address of a Meteora DBC configuration, or empty to let Hilo make one.",
      );
    }
    const config = await this.#read(chainKey, address);
    if (config === undefined) {
      throw new HiloError(
        "bad-value",
        `${address} is not a Meteora DBC configuration on ${networkName(chainKey)}. Check the address, or leave it empty to let Hilo make one.`,
      );
    }
    if (!config.solPaired || !config.token2022 || !config.toDammV2 || config.supply === 0n) {
      throw new HiloError(
        "bad-value",
        "Hilo supports Meteora configurations paired with SOL, with a fixed supply of Token-2022 tokens that graduate to DAMM v2. This one is different: use another, or leave it empty.",
      );
    }
    return { address, config };
  }

  async #read(chainKey: SolanaChainKey, address: string): Promise<DbcConfig | undefined> {
    const [account] = await this.solana.accounts(chainKey, [address]);
    return account?.owner === DBC ? decodeDbcConfig(account.data) : undefined;
  }

  async #createPreset(request: PrepareRequest<"meteora">): Promise<SolanaAddress> {
    const { chainKey, wallet, origin } = request;
    const threshold = thresholdOf(request);
    const { account } = await this.pipeline.sendCreating(
      { purpose: "create-config", chainKey, wallet, to: DBC },
      origin,
      async (config) => {
        const instructions = [await dbcCreatePreset({ config, user: wallet.address, threshold })];
        const { sol } = await this.pipeline.preview({ chainKey, wallet, instructions });
        const rent = sol < 0n ? -sol : 0n;
        return {
          instructions,
          spends: [],
          rent,
          title: "Create a Meteora curve configuration",
          lines: [
            ["Wallet", walletLine(wallet)],
            ["What for", "New tokens on Meteora need one. Hilo makes it once and reuses it"],
            ["Supply of each token", "1000000000, with 6 decimals"],
            ["Graduates", `At ${solText(chainKey, threshold)}, to Meteora DAMM v2`],
            ["Trading fee", `${String(DBC_PRESET.poolFeeBps / 100)} %, to this wallet and Meteora`],
            ["Liquidity", "Locked for good once a token graduates"],
            ["Account rent", solText(chainKey, rent)],
            ["Network", networkName(chainKey)],
          ],
          describe: describeSpends(chainKey),
        };
      },
    );
    return account;
  }
}

function thresholdOf({
  chainKey,
  options,
}: {
  readonly chainKey: SolanaChainKey;
  readonly options: MeteoraTokenOptions;
}): bigint {
  return parseAmount(options.graduateAt, nativeToken(chainKey)).raw;
}

/** One configuration per network, wallet (it collects the fees) and threshold. */
function settingOf(request: {
  readonly chainKey: SolanaChainKey;
  readonly wallet: SolanaWalletOfIntent;
  readonly options: MeteoraTokenOptions;
}): string {
  const { chainKey, wallet } = request;
  return `dbc-config:${chainKey}:${wallet.address}:${thresholdOf(request).toString()}`;
}
