import {
  nativeToken,
  type Amount,
  type SolanaAddress,
  type SolanaChainKey,
  type SolanaTokenProgram,
  type SolanaTokenRef,
} from "@hilo/graph";
import {
  address,
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  fetchEncodedAccount,
  fetchEncodedAccounts,
  type Address,
  type MaybeEncodedAccount,
  type Option,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import {
  decodeMint,
  findAssociatedTokenPda,
  getTokenSize,
  getTokenDecoder,
  type Extension,
  type ExtensionArgs,
} from "@solana-program/token-2022";
import { SYSTEM_PROGRAM_ADDRESS } from "@solana-program/system";
import { ChainError } from "../errors";
import { MAINNET_OFF, mainnetIsOff, type MainnetIsOn } from "../mainnet-gate";
import { isPublicRpc, needsProvider } from "../rpc-config";
import {
  KNOWN_PROGRAMS,
  TOKEN_METADATA_PROGRAM_ADDRESS,
  WRAPPED_SOL_MINT,
  tokenProgramAddress,
  tokenProgramOf,
} from "./programs";
import {
  isSafeBlockhash,
  solanaExplorerUrl,
  solanaRpcConfig,
  type SolanaRpcConfig,
} from "./solana-rpc-config";
import type { TokenAuthorityKind } from "./native-token";
import {
  endpointKind,
  FORK_OF_PUBLIC_LIMITS,
  httpStatus,
  limitsFor,
  RpcQueue,
  type EndpointKind,
  type QueueStats,
} from "./rpc-queue";
import { listTokenAccounts, type TokenAccount } from "./token-accounts";
import { cleanName, decodeMetaplexMetadata, metadataAddress } from "./token-metadata";

const PROTECT_ENV_VAR = "SOLANA_PROTECT_RPC_URL";
const TIMEOUT_MS = 15_000;
/**
 * Listing a wallet's tokens on a fork asks mainnet's RPC each time. Solana's public one takes about
 * ten in a row, then Surfpool waits about 10 seconds for each.
 */
const LIST_TIMEOUT_MS = 60_000;
const LAMPORTS_PER_SOL = 1_000_000_000n;
/** A token's name, symbol and decimals hardly change: shown ones are read again after a minute. */
const MINT_TTL_MS = 60_000;
const MULTIPLE_ACCOUNTS_MAX = 100;
/** The wallet panel's balances, shared by every editor that asks within this time. */
const BALANCES_TTL_MS = 4_000;
/** Token-2022 stores "none" as the all-zero key, which in base58 is the System program's address. */
const NO_PROGRAM = SYSTEM_PROGRAM_ADDRESS;

export type SolanaRpc = Rpc<SolanaRpcApi>;

/** What Hilo needs to know about a mint before it moves the token. */
export interface MintInfo {
  readonly token: SolanaTokenRef;
  readonly name: string | undefined;
  /** Token-2022 transfer hook: needs extra accounts, refused in Phase A (ADR-0022 §4). */
  readonly transferHook: boolean;
  /** Token-2022 transfer fee for the current epoch, if the mint charges one. */
  readonly transferFee: { readonly basisPoints: number; readonly maximum: bigint } | undefined;
  /** Bytes of an associated token account for this mint, which decide its rent. */
  readonly accountSize: number;
  readonly supply: bigint;
  /** Who still holds each power over the token. A missing one was given up, or never existed. */
  readonly authorities: Readonly<Partial<Record<TokenAuthorityKind, SolanaAddress>>>;
  /** Where its name lives: in the mint (Token-2022) or in a Metaplex account. */
  readonly metadataIn: "mint" | "metaplex" | undefined;
}

interface Metadata {
  readonly name: string;
  readonly symbol: string;
  readonly in: "mint" | "metaplex";
  readonly authority: SolanaAddress | undefined;
}

interface Connection {
  readonly config: SolanaRpcConfig;
  readonly rpc: SolanaRpc;
  readonly url: string;
  /** Every request to this endpoint waits its turn here. */
  readonly queue: RpcQueue;
  /** Resolves once the RPC proved which cluster it serves and that the programs exist. */
  readonly verified: Promise<void>;
}

/**
 * The size of an associated token account. Under Token-2022 each has an immutable owner, plus room
 * for what the mint's extensions track per account.
 */
function accountSizeOf(program: SolanaTokenProgram, mint: readonly Extension[]): number {
  if (program === "token") {
    return getTokenSize();
  }
  const extensions: ExtensionArgs[] = [{ __kind: "ImmutableOwner" }];
  for (const { __kind } of mint) {
    if (__kind === "TransferFeeConfig") {
      extensions.push({ __kind: "TransferFeeAmount", withheldAmount: 0n });
    } else if (__kind === "NonTransferable") {
      extensions.push({ __kind: "NonTransferableAccount" });
    } else if (__kind === "TransferHook") {
      extensions.push({ __kind: "TransferHookAccount", transferring: false });
    } else if (__kind === "PausableConfig") {
      extensions.push({ __kind: "PausableAccount" });
    }
  }
  return getTokenSize(extensions);
}

function addressOf(option: Option<Address>): SolanaAddress | undefined {
  return option.__option === "Some" ? (option.value as string as SolanaAddress) : undefined;
}

function held(kind: TokenAuthorityKind, option: Option<Address>): MintInfo["authorities"] {
  const holder = addressOf(option);
  return holder === undefined ? {} : { [kind]: holder };
}

/** The short form of a mint, as its symbol when it has no metadata: `EPjF…Dt1v`. */
export function shortMint(mint: string): string {
  return `${mint.slice(0, 4)}…${mint.slice(-4)}`;
}

/**
 * Read-only clients for the Solana networks. Before first use each RPC must prove its identity
 * (devnet's genesis hash, or Surfpool's own method for the fork) and that every program Hilo uses
 * exists and is executable there.
 */
/** A token in a wallet, over all of its accounts. */
export interface SolanaHolding {
  readonly amount: Amount;
  readonly frozen: boolean;
  readonly collectible: boolean;
}

export class SolanaClients {
  readonly #env: Readonly<Record<string, string | undefined>>;
  readonly #connections = new Map<string, Connection>();
  readonly #walletBalances = new Map<
    string,
    {
      readonly at: number;
      readonly answer: Promise<{ sol: Amount; tokens: Amount[] | undefined }[]>;
    }
  >();
  /** Mints described for display, for MINT_TTL_MS. */
  readonly #mints = new Map<string, { readonly at: number; readonly info: Promise<MintInfo> }>();

  /** `mainnetIsOn` is asked on every use, so turning mainnet off closes open connections too. */
  constructor(
    env: Readonly<Record<string, string | undefined>>,
    private readonly mainnetIsOn: MainnetIsOn = mainnetIsOff,
  ) {
    this.#env = env;
  }

  config(key: string): SolanaRpcConfig {
    const config = solanaRpcConfig(key);
    if (config === undefined) {
      throw new ChainError(`Network "${key}" is not a Solana network Hilo can use.`);
    }
    if (config.network === "mainnet" && !this.mainnetIsOn()) {
      throw new ChainError(MAINNET_OFF);
    }
    return config;
  }

  /** The owner's own sender for mainnet transactions, if set. */
  #protectedUrl(config: SolanaRpcConfig): string | undefined {
    const url = config.network === "mainnet" ? this.#env[PROTECT_ENV_VAR]?.trim() : undefined;
    return url === "" ? undefined : url;
  }

  /** On mainnet, who sees a transaction before it lands. */
  sentThrough(key: string): string | undefined {
    const config = this.config(key);
    if (config.network !== "mainnet") {
      return undefined;
    }
    return this.#protectedUrl(config) === undefined
      ? "Your RPC provider, which passes it on to the network"
      : `The protected sender in ${PROTECT_ENV_VAR}`;
  }

  /**
   * Where signed bytes go: the protected sender when there is one. Such services do little
   * more than send, so it cannot prove its cluster; a blockhash of mainnet, which the
   * keystore requires, makes the transaction worthless anywhere else.
   */
  async sender(key: string): Promise<SolanaRpc> {
    const url = this.#protectedUrl(this.config(key));
    const own = await this.client(key);
    return url === undefined
      ? own
      : createSolanaRpcFromTransport(
          createDefaultRpcTransport({ url: url as `https://${string}` }),
        );
  }

  /** Why Hilo cannot write to a network with these settings, or undefined (ADR-0028 §B2). */
  writeProblem(key: string): string | undefined {
    const config = this.config(key);
    return needsProvider(
      config,
      this.#env[config.envVar]?.trim(),
      (url) => endpointKind(url) === "public" || isPublicRpc(url),
    );
  }

  /** The RPC of a network, once verified. */
  async client(key: string): Promise<SolanaRpc> {
    return (await this.#connect(key)).rpc;
  }

  async #connect(key: string): Promise<Connection> {
    const config = this.config(key);
    let connection = this.#connections.get(key);
    if (connection === undefined) {
      const url = this.#url(config);
      const kind = endpointKind(url);
      const forkOfPublic =
        config.identity.kind === "surfpool" && endpointKind(this.#mainnetUpstream()) === "public";
      const queue = new RpcQueue(
        createDefaultRpcTransport({ url: url as `https://${string}` }),
        kind,
        forkOfPublic ? FORK_OF_PUBLIC_LIMITS : limitsFor(kind, this.#env.HILO_SOLANA_RPS),
      );
      const rpc = createSolanaRpcFromTransport(queue.transport);
      const verified = this.#verify(config, rpc, url);
      connection = { config, rpc, url, queue, verified };
      this.#connections.set(key, connection);
      // A failed check is retried on the next call.
      verified.catch(() => {
        this.#connections.delete(key);
      });
    }
    await connection.verified;
    return connection;
  }

  /** Where Surfpool reads mainnet from: SOLANA_MAINNET_RPC_URL, or the public one when empty. */
  #mainnetUpstream(): string {
    const set = this.#env.SOLANA_MAINNET_RPC_URL?.trim();
    return set === undefined || set === "" ? "https://api.mainnet-beta.solana.com" : set;
  }

  /** The RPC URL of a network: its setting, or the public default when the setting is empty. */
  #url(config: SolanaRpcConfig): string {
    const set = this.#env[config.envVar]?.trim();
    return set === undefined || set === "" ? config.defaultUrl : set;
  }

  /**
   * Who serves a network, and how its requests went, for the editor. Says nothing about the URL,
   * which may hold an API key.
   */
  endpoint(key: string): QueueStats & {
    readonly envVar: string;
    /** The fork reads mainnet's accounts through this, on first use of each. */
    readonly upstream?: { readonly kind: EndpointKind; readonly envVar: string };
  } {
    const config = this.config(key);
    const connection = this.#connections.get(key);
    const kind = endpointKind(this.#url(config));
    return {
      ...(connection?.queue.stats() ?? {
        kind,
        sent: 0,
        limited: 0,
        limitedAt: undefined,
        waiting: 0,
      }),
      envVar: config.envVar,
      ...(config.identity.kind === "surfpool"
        ? {
            upstream: {
              kind: endpointKind(this.#mainnetUpstream()),
              envVar: "SOLANA_MAINNET_RPC_URL",
            },
          }
        : {}),
    };
  }

  async #verify(config: SolanaRpcConfig, rpc: SolanaRpc, url: string): Promise<void> {
    const unreachable = new ChainError(
      `Cannot reach the RPC for ${config.name}. ${
        config.identity.kind === "surfpool"
          ? "Start it with `pnpm start --solana` (or `--solana plain`)."
          : `Check ${config.envVar} in .env.`
      }`,
    );
    if (config.identity.kind === "surfpool") {
      const answer = await surfnetCall(url, "surfnet_getSurfnetInfo", []).catch(() => {
        throw unreachable;
      });
      if (answer.error !== undefined) {
        throw new ChainError(
          `The RPC for ${config.name} is not a Surfpool, so Hilo will not use it as the fork. Fix ${config.envVar} in .env.`,
        );
      }
    } else {
      const genesis = await rpc
        .getGenesisHash()
        .send({ abortSignal: AbortSignal.timeout(TIMEOUT_MS) })
        .catch(() => {
          throw unreachable;
        });
      if (genesis !== config.identity.hash) {
        throw new ChainError(
          `The RPC for ${config.name} serves another cluster (genesis ${genesis}). Fix ${config.envVar} in .env.`,
        );
      }
    }
    const required = KNOWN_PROGRAMS.filter((program) => program.required);
    const accounts = await fetchEncodedAccounts(
      rpc,
      required.map((program) => program.address),
      { abortSignal: AbortSignal.timeout(TIMEOUT_MS) },
    ).catch(() => {
      throw unreachable;
    });
    const missing = required.filter((_, i) => {
      const account = accounts[i];
      return account?.exists !== true || !account.executable;
    });
    if (missing.length > 0) {
      throw new ChainError(
        `${config.name} has no executable ${missing.map((program) => `${program.name} program (${program.address})`).join(", ")}, so Hilo will not use it.`,
      );
    }
  }

  /**
   * Runs `use` with the network's RPC. Kit's errors can quote the URL, which may hold an API key,
   * so failures become a message that names the network and the setting instead.
   */
  async rpc<T>(key: string, what: string, use: (rpc: SolanaRpc) => Promise<T>): Promise<T> {
    const rpc = await this.client(key);
    try {
      return await use(rpc);
    } catch (error) {
      if (error instanceof ChainError) {
        throw error;
      }
      const config = this.config(key);
      const { name, envVar } = config;
      if (httpStatus(error) === 429) {
        throw new ChainError(
          endpointKind(this.#url(config)) === "public"
            ? `Solana's public RPC for ${name} is limiting requests (it failed while ${what}, after Hilo retried). Wait a minute, or set ${envVar} in .env to a provider URL with your own key.`
            : `The RPC for ${name} is limiting requests (it failed while ${what}, after Hilo retried). Wait a minute, or raise HILO_SOLANA_RPS only if your plan allows more.`,
        );
      }
      throw new ChainError(
        `The RPC for ${name} failed while ${what}. Try again, or check ${envVar} in .env.`,
      );
    }
  }

  /** An abort signal for one RPC request. */
  static timeout(ms = TIMEOUT_MS): { abortSignal: AbortSignal } {
    return { abortSignal: AbortSignal.timeout(ms) };
  }

  async balanceOf(owner: SolanaAddress, token: SolanaTokenRef): Promise<Amount> {
    const key = token.chain;
    const raw = await this.rpc(key, "reading a balance", async (rpc) => {
      if (token.address === "native") {
        const { value } = await rpc.getBalance(address(owner)).send(SolanaClients.timeout());
        return value;
      }
      const account = await fetchEncodedAccount(
        rpc,
        await associatedTokenAddress(owner, token),
        SolanaClients.timeout(),
      );
      return account.exists ? getTokenDecoder().decode(account.data).amount : 0n;
    });
    return { raw, decimals: token.decimals, token };
  }

  /** SOL of several addresses in one request, in order. One that does not exist has none. */
  async nativeBalances(key: string, owners: readonly SolanaAddress[]): Promise<Amount[]> {
    const sol = nativeToken(this.config(key).key);
    const accounts = await this.#accounts(key, owners);
    return accounts.map((account) => ({
      raw: account.exists ? account.lamports : 0n,
      decimals: sol.decimals,
      token: sol,
    }));
  }

  /**
   * What the wallet panel shows: SOL and tokens of each wallet. Answers are kept for a few seconds
   * and shared while in flight, so editors refreshing together cost one read.
   */
  async walletBalances(
    key: string,
    owners: readonly SolanaAddress[],
  ): Promise<{ readonly sol: Amount; readonly tokens: Amount[] | undefined }[]> {
    const chain = this.config(key).key;
    const id = `${chain}:${owners.join(",")}`;
    const kept = this.#walletBalances.get(id);
    if (kept !== undefined && Date.now() - kept.at < BALANCES_TTL_MS) {
      return kept.answer;
    }
    const answer = (async () => {
      const [sols, tokens] = await Promise.all([
        this.nativeBalances(key, owners),
        // A wallet whose tokens cannot be listed still shows its SOL.
        Promise.all(owners.map((owner) => this.tokenBalances(key, owner).catch(() => undefined))),
      ]);
      return owners.map((_, i) => ({
        sol: sols[i] ?? { raw: 0n, decimals: 9, token: nativeToken(chain) },
        tokens: tokens[i],
      }));
    })();
    this.#walletBalances.set(id, { at: Date.now(), answer });
    answer.catch(() => this.#walletBalances.delete(id));
    return answer;
  }

  /** Forgets kept balances, after something moved money. */
  forgetBalances(): void {
    this.#walletBalances.clear();
  }

  /** Every token account the wallet owns, empty ones included (ADR-0025). */
  async tokenAccounts(key: string, owner: SolanaAddress): Promise<TokenAccount[]> {
    return this.rpc(key, "listing token accounts", (rpc) =>
      listTokenAccounts(rpc, owner, () => SolanaClients.timeout(LIST_TIMEOUT_MS)),
    );
  }

  /** Every token the wallet holds in its own token accounts, of both token programs. */
  async tokenBalances(key: string, owner: SolanaAddress): Promise<Amount[]> {
    return (await this.holdings(key, owner)).map(({ amount }) => amount);
  }

  /** The same, with what a token account and its mint say about moving it. */
  async holdings(key: string, owner: SolanaAddress): Promise<SolanaHolding[]> {
    const held = await this.rpc(key, "reading token balances", (rpc) =>
      Promise.all(
        (["token", "token-2022"] as const).map(async (program) => {
          const { value } = await rpc
            .getTokenAccountsByOwner(
              address(owner),
              { programId: tokenProgramAddress(program) },
              { encoding: "jsonParsed" },
            )
            .send(SolanaClients.timeout(LIST_TIMEOUT_MS));
          return value.map(({ account }) => account.data.parsed.info);
        }),
      ),
    );
    const totals = new Map<SolanaAddress, bigint>();
    const frozen = new Set<SolanaAddress>();
    for (const { mint, tokenAmount, state } of held.flat()) {
      const key = mint as string as SolanaAddress;
      if (state === "frozen") {
        frozen.add(key);
      }
      totals.set(key, (totals.get(key) ?? 0n) + BigInt(tokenAmount.amount));
    }
    const positive = [...totals].filter(([, raw]) => raw > 0n);
    const infos = await this.mintInfos(
      key,
      positive.map(([mint]) => mint),
    );
    return positive.map(([mint, raw], i) => {
      const info = infos[i];
      if (info === undefined) {
        throw new ChainError(`${mint} is not an SPL token mint.`);
      }
      return {
        amount: { raw, decimals: info.token.decimals, token: info.token },
        frozen: frozen.has(mint),
        collectible: info.token.decimals === 0 && info.supply === 1n,
      };
    });
  }

  async tokenInfo(key: string, mint: SolanaAddress | "native"): Promise<SolanaTokenRef> {
    if (mint === "native") {
      return nativeToken(this.config(key).key);
    }
    return (await this.mintInfo(key, mint)).token;
  }

  /** The mint as the chain describes it: program, decimals, symbol and extensions. Read now. */
  async mintInfo(key: string, mint: SolanaAddress): Promise<MintInfo> {
    const account = await this.rpc(key, "reading a token", (rpc) =>
      fetchEncodedAccount(rpc, address(mint), SolanaClients.timeout()),
    );
    return this.#describeMint(key, mint, account, undefined);
  }

  /**
   * Several mints at once, for display: one `getMultipleAccounts` reads every mint and its Metaplex
   * metadata, and each answer is kept for a minute. Anything that moves tokens uses `mintInfo`.
   */
  async mintInfos(key: string, mints: readonly SolanaAddress[]): Promise<MintInfo[]> {
    const chain = this.config(key).key;
    const now = Date.now();
    const missing = [
      ...new Set(
        mints.filter((mint) => {
          const kept = this.#mints.get(`${chain}:${mint}`);
          return kept === undefined || now - kept.at > MINT_TTL_MS;
        }),
      ),
    ];
    if (missing.length > 0) {
      const reading = this.#readMints(key, missing);
      for (const mint of missing) {
        this.#mints.set(`${chain}:${mint}`, {
          at: now,
          info: reading.then((infos) => {
            const info = infos.get(mint);
            if (info === undefined) {
              throw new ChainError(`${mint} is not an SPL token mint on ${this.config(key).name}.`);
            }
            return info;
          }),
        });
      }
      // A failed read is not kept.
      reading.catch(() => {
        for (const mint of missing) {
          this.#mints.delete(`${chain}:${mint}`);
        }
      });
    }
    return Promise.all(
      mints.map((mint) => {
        const kept = this.#mints.get(`${chain}:${mint}`);
        return kept === undefined ? this.mintInfo(key, mint) : kept.info;
      }),
    );
  }

  async #readMints(
    key: string,
    mints: readonly SolanaAddress[],
  ): Promise<Map<SolanaAddress, MintInfo>> {
    const metadata = await Promise.all(mints.map((mint) => metadataAddress(address(mint))));
    const accounts = await this.#accounts(key, [...mints, ...metadata]);
    const found = new Map<SolanaAddress, MintInfo>();
    await Promise.all(
      mints.map(async (mint, i) => {
        const account = accounts[i];
        if (account === undefined) {
          return;
        }
        try {
          found.set(
            mint,
            await this.#describeMint(key, mint, account, accounts[mints.length + i] ?? null),
          );
        } catch {
          // Not a mint: the caller says so.
        }
      }),
    );
    return found;
  }

  /**
   * Decodes a mint account. `metaplex` is the Metaplex metadata account when it was read with it
   * (null: it does not exist), or undefined to read it now if the mint has no metadata of its own.
   */
  async #describeMint(
    key: string,
    mint: SolanaAddress,
    account: MaybeEncodedAccount,
    metaplex: MaybeEncodedAccount | null | undefined,
  ): Promise<MintInfo> {
    const chain: SolanaChainKey = this.config(key).key;
    const { name: network } = this.config(key);
    const program = account.exists ? tokenProgramOf(account.programAddress) : undefined;
    if (!account.exists || program === undefined) {
      throw new ChainError(`${mint} is not an SPL token mint on ${network}.`);
    }
    let decoded;
    try {
      decoded = decodeMint(account).data;
    } catch {
      throw new ChainError(`${mint} is not an SPL token mint on ${network}.`);
    }
    const extensions: Extension[] =
      decoded.extensions.__option === "Some" ? decoded.extensions.value : [];
    const names = await this.#metadata(key, mint, extensions, metaplex);
    const hook = extensions.find((extension) => extension.__kind === "TransferHook");
    const fee = extensions.find((extension) => extension.__kind === "TransferFeeConfig");
    let transferFee: MintInfo["transferFee"];
    if (fee !== undefined) {
      const epoch = await this.rpc(key, "reading the epoch", async (rpc) => {
        const info = await rpc.getEpochInfo().send(SolanaClients.timeout());
        return info.epoch;
      });
      const current =
        epoch >= fee.newerTransferFee.epoch ? fee.newerTransferFee : fee.olderTransferFee;
      if (current.transferFeeBasisPoints > 0) {
        transferFee = {
          basisPoints: current.transferFeeBasisPoints,
          maximum: current.maximumFee,
        };
      }
    }
    return {
      token: {
        family: "solana",
        chain,
        address: mint,
        symbol: names?.symbol === undefined || names.symbol === "" ? shortMint(mint) : names.symbol,
        decimals: decoded.decimals,
        program,
      },
      name: names?.name === "" ? undefined : names?.name,
      transferHook: hook !== undefined && hook.programId !== NO_PROGRAM,
      transferFee,
      accountSize: accountSizeOf(program, extensions),
      supply: decoded.supply,
      authorities: {
        ...held("mint", decoded.mintAuthority),
        ...held("freeze", decoded.freezeAuthority),
        ...(names?.authority === undefined ? {} : { metadata: names.authority }),
      },
      metadataIn: names?.in,
    };
  }

  /** `mintInfo`, and the same for SOL itself. */
  async describeToken(key: string, token: SolanaAddress | "native"): Promise<MintInfo> {
    if (token !== "native") {
      return this.mintInfo(key, token);
    }
    return {
      token: nativeToken(this.config(key).key),
      name: "Solana",
      transferHook: false,
      transferFee: undefined,
      accountSize: 0,
      supply: 0n,
      authorities: {},
      metadataIn: undefined,
    };
  }

  async #account(key: string, owner: string): Promise<MaybeEncodedAccount> {
    return this.rpc(key, "reading an account", (rpc) =>
      fetchEncodedAccount(rpc, address(owner), SolanaClients.timeout()),
    );
  }

  /** Accounts in order, 100 per `getMultipleAccounts` (the most it takes). */
  async #accounts(key: string, owners: readonly string[]): Promise<MaybeEncodedAccount[]> {
    const chunks: string[][] = [];
    for (let i = 0; i < owners.length; i += MULTIPLE_ACCOUNTS_MAX) {
      chunks.push(owners.slice(i, i + MULTIPLE_ACCOUNTS_MAX));
    }
    const read = await this.rpc(key, "reading accounts", (rpc) =>
      Promise.all(
        chunks.map((chunk) =>
          fetchEncodedAccounts(
            rpc,
            chunk.map((owner) => address(owner)),
            SolanaClients.timeout(),
          ),
        ),
      ),
    );
    return read.flat();
  }

  /** Several accounts at once, in order: their data and the program that owns each. */
  async accounts(
    key: string,
    addresses: readonly string[],
  ): Promise<({ readonly data: Uint8Array; readonly owner: string } | undefined)[]> {
    const found = await this.#accounts(key, addresses);
    return found.map((account) =>
      account.exists
        ? { data: Uint8Array.from(account.data), owner: account.programAddress }
        : undefined,
    );
  }

  /** What token accounts hold, in raw units. One that does not exist holds nothing. */
  async tokenAmounts(key: string, accounts: readonly string[]): Promise<bigint[]> {
    return (await this.#accounts(key, accounts)).map((account) =>
      account.exists ? getTokenDecoder().decode(account.data).amount : 0n,
    );
  }

  async accountExists(key: string, account: string): Promise<boolean> {
    return (await this.#account(key, account)).exists;
  }

  /** What an address is: a wallet (also when nothing is there yet), a token thing or a program. */
  async accountKind(key: string, owner: string): Promise<"wallet" | "token" | "program"> {
    const account = await this.#account(key, owner);
    if (!account.exists) {
      return "wallet";
    }
    if (account.executable) {
      return "program";
    }
    return tokenProgramOf(account.programAddress) === undefined ? "wallet" : "token";
  }

  /** What the wallet holds as wrapped SOL, and all lamports closing that account would free. */
  async wrappedSol(
    key: string,
    owner: SolanaAddress,
  ): Promise<{ readonly tokens: bigint; readonly lamports: bigint }> {
    const account = await this.#account(
      key,
      await associatedTokenAddress(owner, {
        ...nativeToken(this.config(key).key),
        address: WRAPPED_SOL_MINT,
        program: "token",
      }),
    );
    return account.exists
      ? { tokens: getTokenDecoder().decode(account.data).amount, lamports: account.lamports }
      : { tokens: 0n, lamports: 0n };
  }

  /** Refuses to go on unless the program is on this network and can run. */
  async requireProgram(key: string, name: string, program: string): Promise<void> {
    const account = await this.#account(key, program);
    if (!account.exists || !account.executable) {
      throw new ChainError(
        `${this.config(key).name} has no ${name} program. Start it as a fork of mainnet: \`pnpm start --solana\`.`,
      );
    }
  }

  /** Name, symbol and who may change them: Token-2022's own extension, else the Metaplex account. */
  async #metadata(
    key: string,
    mint: SolanaAddress,
    extensions: readonly Extension[],
    known: MaybeEncodedAccount | null | undefined,
  ): Promise<Metadata | undefined> {
    const own = extensions.find((extension) => extension.__kind === "TokenMetadata");
    if (own !== undefined) {
      const { name, symbol, updateAuthority } = own;
      return {
        name: cleanName(name),
        symbol: cleanName(symbol),
        in: "mint",
        authority: addressOf(updateAuthority),
      };
    }
    try {
      const account =
        known === undefined
          ? await this.rpc(key, "reading token metadata", async (rpc) =>
              fetchEncodedAccount(
                rpc,
                await metadataAddress(address(mint)),
                SolanaClients.timeout(),
              ),
            )
          : known;
      const metadata =
        account?.exists === true && account.programAddress === TOKEN_METADATA_PROGRAM_ADDRESS
          ? decodeMetaplexMetadata(account.data)
          : undefined;
      return metadata === undefined
        ? undefined
        : {
            name: metadata.name,
            symbol: metadata.symbol,
            in: "metaplex",
            authority: metadata.mutable
              ? (metadata.updateAuthority as string as SolanaAddress)
              : undefined,
          };
    } catch {
      // Names are for display: a failed read falls back to the mint address.
      return undefined;
    }
  }

  /** Lamports an account of `bytes` bytes needs to be rent-exempt, read from the chain. */
  async rentExemption(key: string, bytes: number): Promise<bigint> {
    return this.rpc(key, "reading rent", (rpc) =>
      rpc.getMinimumBalanceForRentExemption(BigInt(bytes)).send(SolanaClients.timeout()),
    );
  }

  /** Whether a blockhash is safe to sign with on this network (never a real one on the fork). */
  safeBlockhash(key: string, blockhash: string): boolean {
    return isSafeBlockhash(this.config(key), blockhash);
  }

  /** Explorer link of a transaction. The fork's link opens explorer.solana.com on the local RPC. */
  explorerTx(key: string, signature: string): string {
    return this.#explorer(key, "tx", signature);
  }

  explorerAddress(key: string, owner: string): string {
    return this.#explorer(key, "address", owner);
  }

  /** The fork's RPC URL is local and safe to put in a link; devnet's is never used in one. */
  #explorer(key: string, kind: "tx" | "address", id: string): string {
    // Not only through `config`: a mainnet transaction stays in the history while mainnet is off.
    const config = solanaRpcConfig(key) ?? this.config(key);
    const url = config.explorerCluster === "custom" ? this.#url(config) : "";
    return solanaExplorerUrl(config, kind, id, url);
  }

  /**
   * Jito's bundle methods. Surfpool answers them on its own RPC; Jito itself serves mainnet and
   * testnet only, so no other network of Hilo has them (ADR-0023 §9).
   */
  async bundleCall(
    key: string,
    method: "simulateBundle" | "sendBundle",
    params: readonly unknown[],
  ): Promise<{ readonly result: unknown; readonly error: string | undefined }> {
    const { url, config } = await this.#connect(key);
    if (config.identity.kind !== "surfpool") {
      throw new ChainError(
        `${config.name} has no bundles: Jito serves Solana mainnet only. Use the local Solana fork.`,
      );
    }
    const { result, error } = await surfnetCall(url, method, [...params]).catch(() => {
      throw new ChainError("The network did not answer about the bundle.");
    });
    return {
      result,
      error: error === undefined ? undefined : (error.message ?? "no reason given"),
    };
  }

  /** Sets a wallet's SOL on the local fork. Refuses anything that is not Surfpool. */
  async fundOnFork(owner: SolanaAddress, sol = 10n): Promise<Amount> {
    const { url } = await this.#connect("solana-fork");
    const answer = await surfnetCall(url, "surfnet_setAccount", [
      owner,
      { lamports: Number(sol * LAMPORTS_PER_SOL) },
    ]).catch(() => ({ error: { message: "unreachable" } }));
    if (answer.error !== undefined) {
      throw new ChainError("Could not fund the wallet on the Solana fork. Is Surfpool running?");
    }
    return this.balanceOf(owner, nativeToken("solana-fork"));
  }

  /** Sets a wallet's balance of a token on the local fork (its associated token account). */
  async fundTokenOnFork(owner: SolanaAddress, token: SolanaTokenRef, raw: bigint): Promise<Amount> {
    if (token.address === "native" || token.program === undefined) {
      return this.fundOnFork(owner, raw / LAMPORTS_PER_SOL);
    }
    const { url } = await this.#connect("solana-fork");
    const answer = await surfnetCall(url, "surfnet_setTokenAccount", [
      owner,
      token.address,
      { amount: Number(raw) },
      tokenProgramAddress(token.program),
    ]).catch(() => ({ error: { message: "unreachable" } }));
    if (answer.error !== undefined) {
      throw new ChainError(
        `Could not give the wallet ${token.symbol} on the Solana fork. Is Surfpool running?`,
      );
    }
    return this.balanceOf(owner, token);
  }
}

/** The associated token account of a wallet for a token, under the token's own program. */
export async function associatedTokenAddress(
  owner: SolanaAddress,
  token: SolanaTokenRef,
): Promise<Address> {
  if (token.address === "native" || token.program === undefined) {
    throw new ChainError("SOL is held by the wallet itself, not in a token account.");
  }
  const [ata] = await findAssociatedTokenPda({
    owner: address(owner),
    mint: address(token.address),
    tokenProgram: tokenProgramAddress(token.program),
  });
  return ata;
}

interface JsonRpcAnswer {
  readonly result?: unknown;
  readonly error?: { readonly message?: string };
}

/** A Surfpool-only JSON-RPC call (Kit's typed RPC knows only the standard methods). */
async function surfnetCall(url: string, method: string, params: unknown[]): Promise<JsonRpcAnswer> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return (await response.json()) as JsonRpcAnswer;
}
