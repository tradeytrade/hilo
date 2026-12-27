import type { ChainKey } from "@hilo/graph";
import { getAddress, type Address } from "viem";

/**
 * Contracts of Uniswap V3 and of PancakeSwap V3, a fork of it that takes the same calls (ADR-0020,
 * ADR-0024). Never edit an address from memory: change it only from the source below. Before the
 * first use on a network, the runner checks that each one holds bytecode there and that the router
 * names the same factory and wrapped coin.
 */
const UNISWAP_DOCS = "https://developers.uniswap.org/docs/protocols/v3/deployments/";
const UNISWAP_REFERENCE = "https://developers.uniswap.org/contracts/v3/reference/deployments/";
export const DEX_SOURCES = {
  base: `${UNISWAP_REFERENCE}base-deployments`,
  ethereum: `${UNISWAP_REFERENCE}ethereum-deployments`,
  arbitrum: `${UNISWAP_DOCS}v3-arbitrum-deployments`,
  optimism: `${UNISWAP_DOCS}v3-optimism-deployments`,
  polygon: `${UNISWAP_DOCS}v3-polygon-deployments`,
  pancakeswap: "https://developer.pancakeswap.finance/contracts/v3/addresses",
  /** WETH9 on Base is an L2 predeploy; this page lists it for mainnet and Sepolia. */
  baseContracts: "https://docs.base.org/base-chain/network-information/base-contracts",
} as const;

export interface V3Deployment {
  /** The exchange's name, for messages and confirmations. */
  readonly venue: "Uniswap V3" | "PancakeSwap V3";
  /** Its pool fee tiers, in hundredths of a basis point (500 is 0.05 %). */
  readonly feeTiers: readonly number[];
  readonly factory: Address;
  readonly quoterV2: Address;
  /** SwapRouter02, or PancakeSwap's Smart Router. */
  readonly router: Address;
  readonly positionManager: Address;
  /** The ERC-20 that stands for the native coin in pools: WETH, WPOL or WBNB. */
  readonly wrappedNative: Address;
  /** Where these values were read (the page and its table). */
  readonly source: string;
}

type Contracts = Omit<V3Deployment, "venue" | "feeTiers" | "source">;

function contracts(
  factory: string,
  quoterV2: string,
  router: string,
  positionManager: string,
  wrappedNative: string,
): Contracts {
  return {
    factory: getAddress(factory),
    quoterV2: getAddress(quoterV2),
    router: getAddress(router),
    positionManager: getAddress(positionManager),
    wrappedNative: getAddress(wrappedNative),
  };
}

const uniswap = (source: string, addresses: Contracts): V3Deployment => ({
  venue: "Uniswap V3",
  feeTiers: [100, 500, 3000, 10_000],
  ...addresses,
  source,
});
const pancakeSwap = (source: string, addresses: Contracts): V3Deployment => ({
  venue: "PancakeSwap V3",
  feeTiers: [100, 500, 2500, 10_000],
  ...addresses,
  source,
});

const OP_STACK_WETH = "0x4200000000000000000000000000000000000006";

/** Uniswap's contracts on Ethereum, Arbitrum, Optimism and Polygon have the same addresses. */
const shared = (wrappedNative: string): Contracts =>
  contracts(
    "0x1F98431c8aD98523631AE4a59f267346ea31F984",
    "0x61fFE014bA17989E743c5F6cB21bF9697530B21e",
    "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
    "0xC36442b4a4522E871399CD717aBDD847Ab11FE88",
    wrappedNative,
  );

/** Mainnet contracts. A local fork has the same ones: it copies its mainnet's state. */
const MAINNET = {
  base: uniswap(
    `${DEX_SOURCES.base} ("Contract" table, Base column; "Wrapped Native Token Addresses")`,
    contracts(
      "0x33128a8fC17869897dcE68Ed026d694621f6FDfD",
      "0x3d4e44Eb1374240CE5F1B871ab261CD16335B76a",
      "0x2626664c2603336E57B271c5C0b26F421741e481",
      "0x03a520b32C04BF3bEEf7BEb72E919cf822Ed34f1",
      OP_STACK_WETH,
    ),
  ),
  arbitrum: uniswap(
    `${DEX_SOURCES.arbitrum} (Arbitrum One column; "Wrapped Native Token Addresses")`,
    shared("0x82aF49447D8a07e3bd95BD0d56f35241523fBab1"),
  ),
  optimism: uniswap(
    `${DEX_SOURCES.optimism} (OP Mainnet column; "Wrapped Native Token Addresses")`,
    shared(OP_STACK_WETH),
  ),
  polygon: uniswap(
    `${DEX_SOURCES.polygon} (Polygon column; "Wrapped Native Token Addresses")`,
    shared("0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270"),
  ),
  bnb: pancakeSwap(
    `${DEX_SOURCES.pancakeswap} (BSC Mainnet); WBNB from https://tokens.pancakeswap.finance/pancakeswap-extended.json`,
    contracts(
      "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865",
      "0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997",
      "0x13f4EA83D0bd40E75C8222255bc855a974568Dd4",
      "0x46A15B0b27311cedF172AB29E4f4766fbE7F4364",
      "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c",
    ),
  ),
  // No fork to try it on: read from the page on 2026-12-22, and checked on chain like the others.
  ethereum: uniswap(
    `${DEX_SOURCES.ethereum} ("Contract" table, Mainnet column; "Wrapped Native Token Addresses")`,
    shared("0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2"),
  ),
} as const satisfies Partial<Record<ChainKey, V3Deployment>>;

/** Per network Hilo can use. Polygon Amoy has no exchange. */
export const V3_DEXES: Partial<Record<ChainKey, V3Deployment>> = {
  ...MAINNET,
  "anvil-base-fork": MAINNET.base,
  "anvil-arbitrum-fork": MAINNET.arbitrum,
  "anvil-optimism-fork": MAINNET.optimism,
  "anvil-polygon-fork": MAINNET.polygon,
  "anvil-bnb-fork": MAINNET.bnb,
  "base-sepolia": uniswap(
    `${DEX_SOURCES.base} ("Contract" table, Base Sepolia column; "Wrapped Native Token Addresses")`,
    contracts(
      "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
      "0xC5290058841028F1614F3A6F0F5816cAd0df5E27",
      "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4",
      "0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2",
      OP_STACK_WETH,
    ),
  ),
  "arbitrum-sepolia": uniswap(
    `${DEX_SOURCES.arbitrum} (Arbitrum Sepolia column; "Wrapped Native Token Addresses")`,
    contracts(
      "0x248AB79Bbb9bC29bB72f7Cd42F17e054Fc40188e",
      "0x2779a0CC1c3e0E44D2542EC3e79e3864Ae93Ef0B",
      "0x101F443B4d1b059569D643917553c771E1b9663E",
      "0x6b2937Bde17889EDCf8fbD8dE31C3C2a70Bc4d65",
      "0x980B62Da83eFf3D4576C647993b0c1D7faf17c73",
    ),
  ),
  // The page lists two sets; this is the one the router belongs to (ADR-0024).
  "op-sepolia": uniswap(
    `${DEX_SOURCES.optimism} (OP Sepolia column; "Wrapped Native Token Addresses")`,
    contracts(
      "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24",
      "0xC5290058841028F1614F3A6F0F5816cAd0df5E27",
      "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4",
      "0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2",
      OP_STACK_WETH,
    ),
  ),
  "bnb-testnet": pancakeSwap(
    `${DEX_SOURCES.pancakeswap} (BSC Testnet); the wrapped coin from the router's own WETH9()`,
    contracts(
      "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865",
      "0xbC203d7f83677c7ed3F7acEc959963E7F4ECC5C2",
      "0x9a489505a00cE272eAa5e07Dba6491314CaE3796",
      "0x427bF5b37357632377eCbEC9de3626C71A5396c1",
      "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd",
    ),
  ),
  sepolia: uniswap(
    `${DEX_SOURCES.ethereum} ("Contract" table, Ethereum Sepolia column; "Wrapped Native Token Addresses")`,
    contracts(
      "0x0227628f3F023bb0B980b67D528571c95c6DaC1c",
      "0xEd1f6473345F45b75F8179591dd5bA1888cf2FB3",
      "0x3bFA4769FB09eefC5a80d6E87c3B9C650f7Ae48E",
      "0x1238536071E1c677A632429e3655c799b22cDA52",
      "0xfff9976782d46cc05630d1f6ebab18b2324d6b14",
    ),
  ),
};

/** The contracts a deployment names, for the bytecode check. */
export function contractsOf(deployment: V3Deployment): readonly [string, Address][] {
  return [
    ["factory", deployment.factory],
    ["quoter", deployment.quoterV2],
    ["router", deployment.router],
    ["position manager", deployment.positionManager],
    ["wrapped coin", deployment.wrappedNative],
  ];
}
