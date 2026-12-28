import { KNOWN_CHAINS, networkOfChain, type ChainInfo, type ChainKey } from "@hilo/graph";

export interface RpcConfig {
  /**
   * Mainnet: the variable of an RPC that keeps transactions out of the public mempool, where the
   * network has one.
   */
  readonly protectEnvVar?: string;
  readonly key: ChainKey;
  readonly chainId: number;
  /** For messages: "Arbitrum fork". */
  readonly name: string;
  readonly network: ChainInfo["network"];
  /** Environment variable that overrides the RPC URL. */
  readonly envVar: string;
  readonly defaultUrl: string;
  /** Block explorer, without a trailing slash. Undefined for a local fork. */
  readonly explorer: string | undefined;
  /** Where to get test coins, for testnets. From the network's own docs. */
  readonly faucet: string | undefined;
  /** Where a local fork copies its state from. Undefined for testnets. */
  readonly fork: ForkSource | undefined;
}

/** What a chain says about itself, in `@hilo/graph`. */
type Identity = "key" | "chainId" | "name" | "network";

export interface ForkSource {
  /** The network's name in `pnpm fork <name>`. */
  readonly network: string;
  readonly port: number;
  /** Environment variable with the read-only mainnet RPC to fork from, and its public default. */
  readonly sourceEnvVar: string;
  readonly defaultSource: string;
}

function fork(
  network: string,
  port: number,
  envVar: string,
  source: readonly [envVar: string, url: string],
): Omit<RpcConfig, Identity> {
  return {
    envVar,
    defaultUrl: `http://127.0.0.1:${String(port)}`,
    explorer: undefined,
    faucet: undefined,
    fork: { network, port, sourceEnvVar: source[0], defaultSource: source[1] },
  };
}

function testnet(
  envVar: string,
  defaultUrl: string,
  explorer: string,
  faucet: string,
): Omit<RpcConfig, Identity> {
  return { envVar, defaultUrl, explorer, faucet, fork: undefined };
}

/** A mainnet: read through the variable its fork reads from. The public default is for reads only. */
function mainnet(
  source: readonly [envVar: string, url: string],
  explorer: string,
  protectEnvVar?: string,
): Omit<RpcConfig, Identity> {
  return {
    envVar: source[0],
    defaultUrl: source[1],
    explorer,
    faucet: undefined,
    fork: undefined,
    ...(protectEnvVar === undefined ? {} : { protectEnvVar }),
  };
}

/** Each mainnet's variable in `.env`, and its public RPC. */
const MAINNETS = {
  base: ["BASE_RPC_URL", "https://mainnet.base.org"],
  arbitrum: ["ARBITRUM_RPC_URL", "https://arb1.arbitrum.io/rpc"],
  optimism: ["OPTIMISM_RPC_URL", "https://optimism-rpc.publicnode.com"],
  polygon: ["POLYGON_RPC_URL", "https://polygon.drpc.org"],
  bnb: ["BNB_RPC_URL", "https://bsc-dataseed.bnbchain.org"],
  ethereum: ["ETHEREUM_RPC_URL", "https://ethereum-rpc.publicnode.com"],
} as const;

/**
 * Networks the runner may talk to: local forks, testnets and mainnets. A fork's source is only read, by anvil. Sources of the
 * public URLs, explorers and faucets: each network's docs, listed in ADR-0024; mainnet explorers as
 * in viem's chain definitions, checked on 2026-12-22.
 */
const RPC: Partial<Record<ChainKey, Omit<RpcConfig, Identity>>> = {
  "anvil-base-fork": fork("base", 8545, "HILO_FORK_RPC_URL", MAINNETS.base),
  "anvil-arbitrum-fork": fork("arbitrum", 8546, "HILO_ARBITRUM_FORK_RPC_URL", MAINNETS.arbitrum),
  "anvil-optimism-fork": fork("optimism", 8547, "HILO_OPTIMISM_FORK_RPC_URL", MAINNETS.optimism),
  "anvil-polygon-fork": fork("polygon", 8548, "HILO_POLYGON_FORK_RPC_URL", MAINNETS.polygon),
  "anvil-bnb-fork": fork("bnb", 8549, "HILO_BNB_FORK_RPC_URL", MAINNETS.bnb),
  "base-sepolia": testnet(
    "BASE_SEPOLIA_RPC_URL",
    "https://sepolia.base.org",
    "https://sepolia.basescan.org",
    "https://docs.base.org/get-started/get-funds",
  ),
  "arbitrum-sepolia": testnet(
    "ARBITRUM_SEPOLIA_RPC_URL",
    "https://sepolia-rollup.arbitrum.io/rpc",
    "https://sepolia.arbiscan.io",
    "https://docs.arbitrum.io/chain-info",
  ),
  "op-sepolia": testnet(
    "OP_SEPOLIA_RPC_URL",
    "https://sepolia.optimism.io",
    "https://sepolia-optimism.etherscan.io",
    "https://console.optimism.io/faucet",
  ),
  "polygon-amoy": testnet(
    "POLYGON_AMOY_RPC_URL",
    "https://polygon-amoy.drpc.org",
    "https://amoy.polygonscan.com",
    "https://faucet.polygon.technology",
  ),
  "bnb-testnet": testnet(
    "BNB_TESTNET_RPC_URL",
    "https://bsc-testnet-dataseed.bnbchain.org",
    "https://testnet.bscscan.com",
    "https://testnet.bnbchain.org/faucet-smart",
  ),
  sepolia: testnet(
    "SEPOLIA_RPC_URL",
    "https://ethereum-sepolia-rpc.publicnode.com",
    "https://sepolia.etherscan.io",
    "https://ethereum.org/developers/docs/networks/#sepolia",
  ),
  base: mainnet(MAINNETS.base, "https://basescan.org"),
  arbitrum: mainnet(MAINNETS.arbitrum, "https://arbiscan.io"),
  optimism: mainnet(MAINNETS.optimism, "https://optimistic.etherscan.io"),
  polygon: mainnet(MAINNETS.polygon, "https://polygonscan.com", "POLYGON_PROTECT_RPC_URL"),
  bnb: mainnet(MAINNETS.bnb, "https://bscscan.com", "BNB_PROTECT_RPC_URL"),
  ethereum: mainnet(MAINNETS.ethereum, "https://etherscan.io", "ETHEREUM_PROTECT_RPC_URL"),
};

export function rpcConfig(key: string): RpcConfig | undefined {
  const chain = KNOWN_CHAINS.find((known) => known.key === key && known.family === "evm");
  const rpc = chain === undefined ? undefined : RPC[chain.key];
  return chain?.family !== "evm" || rpc === undefined
    ? undefined
    : {
        key: chain.key,
        chainId: chain.chainId,
        name: chain.name,
        network: chain.network,
        ...rpc,
      };
}

export function supportedChains(): RpcConfig[] {
  return KNOWN_CHAINS.flatMap((chain) => {
    const config = rpcConfig(chain.key);
    return config === undefined ? [] : [config];
  });
}

export interface ForkConfig extends RpcConfig {
  readonly fork: ForkSource;
}

/** Every local EVM fork Hilo can start, in the order the editor lists the networks. */
export function evmForks(): ForkConfig[] {
  return supportedChains().flatMap((config) =>
    config.fork === undefined ? [] : [{ ...config, fork: config.fork }],
  );
}

/**
 * The read-only RPC a fork copies from: the setting, or the network's public one. An empty value
 * (`BASE_RPC_URL=` in .env, or a missing secret in CI) means the public one too.
 */
export function forkSource(
  { fork }: ForkConfig,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const set = env[fork.sourceEnvVar];
  return set === undefined || set === "" ? fork.defaultSource : set;
}

/** A fork by its network's name, as in `pnpm fork arbitrum`. */
export function forkNamed(network: string): ForkConfig | undefined {
  return evmForks().find(({ fork }) => fork.network === network);
}

export function requireFork(network: string): ForkConfig {
  const config = forkNamed(network);
  if (config === undefined) {
    throw new Error(`Hilo has no local fork of "${network}".`);
  }
  return config;
}

const hostOf = (url: string): string | undefined => {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
};

const PUBLIC_HOSTS: ReadonlySet<string> = new Set(
  Object.values(MAINNETS).flatMap(([, url]) => hostOf(url) ?? []),
);

/** Whether a URL is a public RPC: fine to read from, but it lags and limits requests. */
export function isPublicRpc(url: string): boolean {
  const host = hostOf(url);
  return host !== undefined && (PUBLIC_HOSTS.has(host) || host.endsWith(".publicnode.com"));
}

/**
 * Why a mainnet cannot be written to: it has no provider RPC of the owner's (ADR-0028 §B2).
 * Undefined when it can, and for forks and testnets, which may use public RPCs.
 */
export function needsProvider(
  config: Pick<RpcConfig, "name" | "network" | "envVar">,
  url: string | undefined,
  isPublic: (url: string) => boolean = isPublicRpc,
): string | undefined {
  if (config.network !== "mainnet" || (url !== undefined && url !== "" && !isPublic(url))) {
    return undefined;
  }
  return url === undefined || url === ""
    ? `Add ${config.envVar} to .env to use ${config.name} on mainnet, then restart Hilo.`
    : `${config.envVar} is a public RPC, which cannot send. Set it to a provider's URL with your own key, then restart Hilo.`;
}

/** What to do when a fork does not answer. */
export function startForkHint(config: RpcConfig): string | undefined {
  return config.fork === undefined
    ? undefined
    : `The ${config.name} is not running. Start it with \`pnpm fork ${config.fork.network}\`.`;
}

/**
 * Gas limit over the estimate, in percent. PancakeSwap pools also settle farming rewards, so the
 * same swap can need 13 % more gas a moment later (ADR-0024). Unused gas is not charged.
 */
export function gasMarginPct(key: string): bigint {
  return networkOfChain(key)?.key === "bnb" ? 40n : 20n;
}

/** Whether the network charges for data published to Ethereum, on top of gas (the OP Stack). */
export function chargesDataFee(key: string): boolean {
  // Forks do not: anvil only charges gas.
  const network = networkOfChain(key)?.key;
  return (network === "optimism" || network === "base") && rpcConfig(key)?.fork === undefined;
}
