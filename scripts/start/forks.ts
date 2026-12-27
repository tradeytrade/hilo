import {
  anvilArgs,
  assertSafeForkChainId,
  evmForks,
  forkNamed,
  forkSource,
  requireFork,
  type ForkConfig,
} from "@hilo/chain";

type Env = Readonly<Record<string, string | undefined>>;

/** The networks `pnpm fork` and `pnpm start --fork` accept. */
export const FORK_NAMES: readonly string[] = evmForks().map(({ fork }) => fork.network);

/** One local EVM chain to start: a fork, or an empty chain in the place of Base's fork. */
export interface LocalChain {
  readonly config: ForkConfig;
  readonly plain: boolean;
  readonly url: URL;
  readonly port: number;
  readonly args: readonly string[];
  /** "Arbitrum fork (chain 31338), from arb1.arbitrum.io". */
  readonly describe: string;
}

/**
 * Reads names such as ["arbitrum", "bnb"] or ["arbitrum,bnb"]. "plain" is an empty chain and
 * stands alone, since it takes the place of Base's fork. Throws with what is allowed.
 */
export function parseForkNames(words: readonly string[]): readonly string[] {
  const names = [
    ...new Set(words.flatMap((word) => word.split(",")).filter((name) => name !== "")),
  ];
  const unknown = names.find((name) => name !== "plain" && forkNamed(name) === undefined);
  if (unknown !== undefined) {
    throw new Error(
      `Hilo has no fork called "${unknown}". Choose from ${FORK_NAMES.join(", ")}, or plain for an empty chain.`,
    );
  }
  if (names.includes("plain") && names.length > 1) {
    throw new Error('"plain" is an empty chain in the place of the Base fork, so it runs alone.');
  }
  return names;
}

/** What to start for one name. Throws when its URL is not on this computer. */
export function localChain(name: string, env: Env): LocalChain {
  const plain = name === "plain";
  const config = plain ? requireFork("base") : requireFork(name);
  assertSafeForkChainId(config.chainId);
  const set = env[config.envVar];
  const url = new URL(set === undefined || set === "" ? config.defaultUrl : set);
  if (url.hostname !== "127.0.0.1") {
    throw new Error(`${config.envVar} must point at 127.0.0.1, not ${url.hostname}.`);
  }
  const port = url.port === "" ? config.fork.port : Number(url.port);
  const source = forkSource(config, env);
  const chain = `chain ${String(config.chainId)}`;
  return {
    config,
    plain,
    url,
    port,
    args: anvilArgs({ port, chainId: config.chainId, forkUrl: plain ? undefined : source }),
    describe: plain
      ? `Empty local chain (${chain})`
      : // Only the host: the URL may hold an API key.
        `${config.name} (${chain}), from ${new URL(source).host}`,
  };
}
