import {
  ChainError,
  USDC_MINT,
  type MainnetReader,
  V3_DEXES,
  mainnetSource,
  shortMint,
  supportedChains,
  type ChainClients,
  type SolanaClients,
  type TokenAccount,
} from "@hilo/chain";
import {
  KNOWN_CHAINS,
  STABLECOINS,
  findChain,
  formatAmount,
  formatUnits,
  nativeToken,
  networkOfChain,
  type ChainFamily,
  type ChainKey,
  type EvmTokenRef,
  type SolanaAddress,
} from "@hilo/graph";
import { erc20Abi, getAddress, isAddress, type Address } from "viem";
import type { WalletRow } from "./wallet-service";

/** What the check reads. Tests replace it; `liveReads` reads the networks themselves. */
export interface BalanceReads {
  evmNative(chain: string, owner: Address): Promise<bigint>;
  /** 0 when the address holds no contract there. */
  evmToken(chain: string, owner: Address, token: Address): Promise<bigint>;
  evmDecimals(chain: string, token: Address): Promise<number>;
  solanaNative(chain: string, owner: SolanaAddress): Promise<bigint>;
  solanaTokenAccounts(chain: string, owner: SolanaAddress): Promise<TokenAccount[]>;
}

/** A token Hilo knows on one network: its own list, or the wallet's history. */
export interface KnownToken {
  readonly address: Address;
  readonly symbol: string;
  /** Unknown for tokens only the history names; read when the wallet holds some. */
  readonly decimals: number | undefined;
}

/** What one network says about a wallet. */
export interface NetworkCheck {
  readonly chain: string;
  readonly name: string;
  readonly version: "testnet" | "mainnet";
  readonly state: "empty" | "holds" | "unchecked";
  /** What it holds there, in words: "0.00002 ETH". */
  readonly holdings: readonly string[];
  /** Why it could not be checked. */
  readonly problem?: string;
  /** Solana: empty token accounts, whose rent counts as holding something. */
  readonly emptyAccounts?: {
    readonly count: number;
    /** "0.00407856 SOL". */
    readonly rent: string;
    /** Whether Hilo can close them here (it signs on Devnet, never on mainnet). */
    readonly closable: boolean;
  };
}

export interface WalletCheck {
  readonly walletId: string;
  readonly checkedAt: number;
  readonly networks: readonly NetworkCheck[];
  /** Every network answered, and none holds anything. */
  readonly empty: boolean;
}

/** On EVM, Hilo can only look for tokens it knows. Said wherever a check is shown. */
export const UNKNOWN_TOKENS_NOTE =
  "EVM networks cannot list every token an address holds: Hilo checked the coin, its stablecoins and wrapped coins, and every token this wallet traded in Hilo. Tokens it never saw cannot be detected.";

/** The networks checked for a family: testnets and mainnets, never a local fork (ADR-0025 §2). */
export function checkedChains(family: ChainFamily): ChainKey[] {
  return KNOWN_CHAINS.filter((chain) => {
    if (chain.family !== family) {
      return false;
    }
    if (chain.network === "mainnet") {
      return mainnetSource(chain.key) !== undefined;
    }
    return (
      chain.network === "testnet" &&
      (family === "solana" || supportedChains().some(({ key }) => key === chain.key))
    );
  }).map((chain) => chain.key);
}

/** Reads testnets through the runner's clients, and mainnets through the read-only reader. */
export function liveReads(
  chains: ChainClients,
  solana: SolanaClients,
  mainnet: MainnetReader,
): BalanceReads {
  const isMainnet = (chain: string): boolean => findChain(chain)?.network === "mainnet";
  const tokenOf = (chain: string, token: Address): EvmTokenRef => ({
    family: "evm",
    chainId: chains.config(chain).chainId,
    address: token,
    symbol: "",
    decimals: 0,
  });
  return {
    evmNative: async (chain, owner) =>
      isMainnet(chain)
        ? mainnet.evmNative(chain, owner)
        : (await chains.balanceOf(owner, nativeToken(chains.config(chain).chainId))).raw,
    evmToken: (chain, owner, token) =>
      isMainnet(chain)
        ? mainnet.evmToken(chain, owner, token)
        : chains.rpc(chain, "reading a token balance", async (client) => {
            const code = await client.getCode({ address: token });
            return code === undefined || code === "0x"
              ? 0n
              : (await chains.balanceOf(owner, tokenOf(chain, token))).raw;
          }),
    evmDecimals: (chain, token) =>
      isMainnet(chain)
        ? mainnet.evmDecimals(chain, token)
        : chains.rpc(chain, "reading a token", (client) =>
            client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
          ),
    solanaNative: async (chain, owner) =>
      isMainnet(chain)
        ? mainnet.solanaNative(owner)
        : (await solana.balanceOf(owner, nativeToken(solana.config(chain).key))).raw,
    solanaTokenAccounts: (chain, owner) =>
      isMainnet(chain) ? mainnet.solanaTokenAccounts(owner) : solana.tokenAccounts(chain, owner),
  };
}

/** The tokens Hilo knows on a chain without the history: its stablecoin and its wrapped coin. */
export function listedTokens(chain: ChainKey): KnownToken[] {
  const tokens: KnownToken[] = [];
  const stable = STABLECOINS[chain];
  if (stable?.family === "evm" && stable.address !== "native") {
    tokens.push({ address: stable.address, symbol: stable.symbol, decimals: stable.decimals });
  }
  const network = networkOfChain(chain);
  // Mainnets share their fork's deployment table.
  const fork = network?.mainnet === chain ? network.fork : undefined;
  const dex = V3_DEXES[chain] ?? (fork === undefined ? undefined : V3_DEXES[fork]);
  const info = findChain(chain);
  if (dex !== undefined && info !== undefined) {
    tokens.push({ address: dex.wrappedNative, symbol: `W${info.nativeSymbol}`, decimals: 18 });
  }
  return tokens;
}

/** "USDC (0x…)", as the history writes a token, read back. */
const TOKEN_LINE = /^(\S+) \((0x[0-9a-fA-F]{40})\)$/;
const TOKEN_LABELS = new Set(["Token", "Token paid", "Token received"]);

/**
 * The tokens a wallet's transactions named, by the chain where they count: a fork's on its mainnet,
 * since a fork copies mainnet's tokens.
 */
export function historyTokens(
  rows: readonly {
    readonly chainKey: string;
    readonly lines: readonly (readonly [string, string])[];
  }[],
): Map<string, KnownToken[]> {
  const found = new Map<string, Map<string, KnownToken>>();
  for (const { chainKey, lines } of rows) {
    const chain = findChain(chainKey);
    const network = networkOfChain(chainKey);
    const target = chain?.network === "fork" ? network?.mainnet : chainKey;
    if (target === undefined) {
      continue;
    }
    for (const [label, text] of lines) {
      const match = TOKEN_LABELS.has(label) ? TOKEN_LINE.exec(text) : null;
      const [, symbol, address] = match ?? [];
      if (symbol !== undefined && address !== undefined && isAddress(address)) {
        const tokens = found.get(target) ?? new Map<string, KnownToken>();
        tokens.set(address.toLowerCase(), {
          address: getAddress(address),
          symbol,
          decimals: undefined,
        });
        found.set(target, tokens);
      }
    }
  }
  return new Map([...found].map(([chain, tokens]) => [chain, [...tokens.values()]]));
}

function problemOf(error: unknown): string {
  return error instanceof ChainError || error instanceof Error
    ? error.message
    : "It did not answer.";
}

const SOL_DECIMALS = 9;

/**
 * Whether a wallet holds anything, network by network (ADR-0025 §2). Every network is read at once;
 * one that does not answer is reported as not checked, and the wallet does not count as empty.
 */
export class WalletChecker {
  constructor(
    private readonly reads: BalanceReads,
    /** The tokens the wallet's history names, by chain. */
    private readonly traded: (walletId: string) => Map<string, KnownToken[]>,
    private readonly now: () => number = Date.now,
  ) {}

  async check(wallet: WalletRow): Promise<WalletCheck> {
    const traded = this.traded(wallet.id);
    const networks = await Promise.all(
      checkedChains(wallet.family).map((chain) =>
        wallet.family === "solana"
          ? this.#solana(chain, wallet.address)
          : this.#evm(chain, wallet.address, traded.get(chain) ?? []),
      ),
    );
    return {
      walletId: wallet.id,
      checkedAt: this.now(),
      networks,
      empty: networks.every(({ state }) => state === "empty"),
    };
  }

  #base(chain: string): Pick<NetworkCheck, "chain" | "name" | "version"> {
    const info = findChain(chain);
    return {
      chain,
      name: info?.name ?? chain,
      version: info?.network === "mainnet" ? "mainnet" : "testnet",
    };
  }

  async #evm(
    chain: ChainKey,
    owner: Address,
    traded: readonly KnownToken[],
  ): Promise<NetworkCheck> {
    const base = this.#base(chain);
    const info = findChain(chain);
    if (info?.family !== "evm") {
      return { ...base, state: "unchecked", holdings: [], problem: "Not an EVM network." };
    }
    const tokens = new Map<string, KnownToken>();
    for (const token of [...listedTokens(chain), ...traded]) {
      const key = token.address.toLowerCase();
      // A listed token's decimals beat the history's unknown ones.
      if (!tokens.has(key) || tokens.get(key)?.decimals === undefined) {
        tokens.set(key, token);
      }
    }
    try {
      const native = await this.reads.evmNative(chain, owner);
      const held = await Promise.all(
        [...tokens.values()].map(async (token) => {
          const raw = await this.reads.evmToken(chain, owner, token.address);
          if (raw === 0n) {
            return undefined;
          }
          const decimals = token.decimals ?? (await this.reads.evmDecimals(chain, token.address));
          return formatAmount({
            raw,
            decimals,
            token: { family: "evm", chainId: info.chainId, ...token, decimals },
          });
        }),
      );
      const holdings = [
        ...(native > 0n
          ? [formatAmount({ raw: native, decimals: 18, token: nativeToken(info.chainId) })]
          : []),
        ...held.filter((text): text is string => text !== undefined),
      ];
      return { ...base, state: holdings.length === 0 ? "empty" : "holds", holdings };
    } catch (error) {
      return { ...base, state: "unchecked", holdings: [], problem: problemOf(error) };
    }
  }

  async #solana(chain: ChainKey, owner: SolanaAddress): Promise<NetworkCheck> {
    const base = this.#base(chain);
    const sol = (raw: bigint): string =>
      formatAmount({
        raw,
        decimals: SOL_DECIMALS,
        token: nativeToken(chain === "solana" ? "solana" : "solana-devnet"),
      });
    try {
      const [native, accounts] = await Promise.all([
        this.reads.solanaNative(chain, owner),
        this.reads.solanaTokenAccounts(chain, owner),
      ]);
      const holdings = [
        ...(native > 0n ? [sol(native)] : []),
        ...accounts
          .filter(({ raw }) => raw > 0n)
          .map(({ raw, decimals, mint }) => {
            const what = mint === USDC_MINT ? "USDC" : `of token ${shortMint(mint)}`;
            return `${formatUnits(raw, decimals)} ${what}`;
          }),
      ];
      const empty = accounts.filter(({ raw }) => raw === 0n);
      const rent = empty.reduce((sum, { lamports }) => sum + lamports, 0n);
      return {
        ...base,
        state: holdings.length === 0 && empty.length === 0 ? "empty" : "holds",
        holdings,
        ...(empty.length === 0
          ? {}
          : {
              emptyAccounts: {
                count: empty.length,
                rent: sol(rent),
                closable: findChain(chain)?.network === "testnet",
              },
            }),
      };
    } catch (error) {
      return { ...base, state: "unchecked", holdings: [], problem: problemOf(error) };
    }
  }
}
