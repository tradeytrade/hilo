import {
  STABLECOINS,
  findChain,
  formatAmount,
  knownStablecoin,
  nativeToken,
  noExchangeMessage,
  requireNetwork,
  type Amount,
  type EvmTokenRef,
} from "@hilo/graph";
import {
  BaseError,
  createPublicClient,
  createTestClient,
  erc20Abi,
  http,
  parseEther,
  type Address,
  type PublicClient,
} from "viem";
import { ChainError, RevertedError, revertReason, isRateLimited } from "./errors";
import { MAINNET_OFF, mainnetIsOff, type MainnetIsOn } from "./mainnet-gate";
import {
  needsProvider,
  rpcConfig,
  startForkHint,
  supportedChains,
  type RpcConfig,
} from "./rpc-config";
import { V3_DEXES, type V3Deployment } from "./v3-dex/deployments";
import { deploymentProblem } from "./v3-dex/swap";

class WrongDeploymentError extends ChainError {}

/** The contract answered nothing at all: it has no such function. */
function isEmptyAnswer(error: unknown): boolean {
  return (
    error instanceof BaseError &&
    error.walk((inner) => inner instanceof Error && inner.name.startsWith("AbiDecoding")) !== null
  );
}

function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

interface Connection {
  readonly config: RpcConfig;
  readonly client: PublicClient;
  readonly url: string;
  /** Resolves once the RPC proved it serves the expected chain. */
  readonly verified: Promise<void>;
}

/**
 * Read-only clients for the supported networks. Before first use, each RPC must answer with the
 * chain ID it is configured for, so a misconfigured URL (e.g. a mainnet RPC as the fork) is refused.
 */
export class ChainClients {
  readonly #env: Readonly<Record<string, string | undefined>>;
  readonly #connections = new Map<string, Connection>();
  readonly #dexes = new Map<string, Promise<V3Deployment>>();
  /** Clients of protected RPCs, once they proved their chain. */
  readonly #senders = new Map<string, Promise<PublicClient>>();

  /** `mainnetIsOn` is asked on every use, so turning mainnet off closes open connections too. */
  constructor(
    env: Readonly<Record<string, string | undefined>>,
    private readonly mainnetIsOn: MainnetIsOn = mainnetIsOff,
  ) {
    this.#env = env;
  }

  config(key: string): RpcConfig {
    const config = rpcConfig(key);
    if (config === undefined) {
      throw new ChainError(`${findChain(key)?.name ?? key} is not an EVM network Hilo can use.`);
    }
    if (config.network === "mainnet" && !this.mainnetIsOn()) {
      throw new ChainError(MAINNET_OFF);
    }
    return config;
  }

  /**
   * Why Hilo cannot write to a network with these settings, or undefined. Mainnets need the owner's
   * own provider RPC: a public one lags, and may not carry a nonce or a broadcast (ADR-0028 §B2).
   */
  writeProblem(key: string): string | undefined {
    const config = this.config(key);
    return needsProvider(config, this.#env[config.envVar]?.trim());
  }

  async client(key: string): Promise<PublicClient> {
    const config = this.config(key);
    let connection = this.#connections.get(key);
    if (connection === undefined) {
      const set = this.#env[config.envVar]?.trim();
      // An empty value (`SEPOLIA_RPC_URL=` in .env) means the default too.
      const url = set === undefined || set === "" ? config.defaultUrl : set;
      const client = createPublicClient({
        transport: http(url, { timeout: 15_000, retryCount: 2 }),
      });
      const verified = client.getChainId().then(
        (actual) => {
          if (actual !== config.chainId) {
            throw new ChainError(
              `The RPC for ${config.name} serves chain ${String(actual)}, not ${String(config.chainId)}. Fix ${config.envVar} in .env.`,
            );
          }
        },
        () => {
          throw new ChainError(
            startForkHint(config) ??
              `Cannot reach the RPC for ${config.name}. Check your connection, or ${config.envVar} in .env.`,
          );
        },
      );
      connection = { config, client, url, verified };
      this.#connections.set(key, connection);
      // A failed check is retried on the next call.
      verified.catch(() => {
        this.#connections.delete(key);
      });
    }
    await connection.verified;
    return connection.client;
  }

  /** The owner's protected RPC for this network, if it has one and it is set. */
  #protected(config: RpcConfig): { readonly url: string; readonly envVar: string } | undefined {
    const { protectEnvVar: envVar } = config;
    const url = envVar === undefined ? undefined : this.#env[envVar]?.trim();
    return envVar === undefined || url === undefined || url === "" ? undefined : { url, envVar };
  }

  /**
   * On mainnet, who sees a transaction before it lands. Sources, read 2026-12-22:
   * - https://docs.optimism.io/op-stack/protocol/differences ("Mempool rules")
   * - https://docs.base.org/base-chain/network-information/block-building ("Mempool Visibility")
   * - https://docs.arbitrum.io/how-arbitrum-works/deep-dives/sequencer
   */
  sentThrough(key: string): string | undefined {
    const config = this.config(key);
    if (config.network !== "mainnet") {
      return undefined;
    }
    if (config.protectEnvVar === undefined) {
      return "Your RPC provider, which passes it to the network's sequencer. There is no public mempool";
    }
    return this.#protected(config) === undefined
      ? `Your RPC provider, to the public mempool: others can see it before it lands, and trade around it. Set ${config.protectEnvVar} in .env to avoid that`
      : `The protected RPC in ${config.protectEnvVar}, not the public mempool`;
  }

  /**
   * Where signed bytes go: the protected RPC when there is one, and never anywhere else then.
   * `hidden` means other nodes cannot see the transaction until it lands.
   */
  async sender(key: string): Promise<{ readonly client: PublicClient; readonly hidden: boolean }> {
    const config = this.config(key);
    const own = this.#protected(config);
    if (own === undefined) {
      return { client: await this.client(key), hidden: false };
    }
    let sender = this.#senders.get(key);
    if (sender === undefined) {
      const client = createPublicClient({ transport: http(own.url, { timeout: 15_000 }) });
      sender = client.getChainId().then(
        (actual) => {
          if (actual !== config.chainId) {
            throw new ChainError(
              `${own.envVar} serves chain ${String(actual)}, not ${config.name} (${String(config.chainId)}). Fix it in .env.`,
            );
          }
          return client;
        },
        () => {
          throw new ChainError(
            `Cannot reach the protected RPC for ${config.name}. Check ${own.envVar} in .env.`,
          );
        },
      );
      this.#senders.set(key, sender);
      // A failed check is retried on the next call.
      sender.catch(() => this.#senders.delete(key));
    }
    return { client: await sender, hidden: true };
  }

  /**
   * The verified RPC URL of a network, for a throwaway local fork of it (the token safety check).
   * It may hold an API key: never log it or put it in an error.
   */
  sandboxSource(key: string): Promise<string> {
    return this.#url(key);
  }

  async #url(key: string): Promise<string> {
    await this.client(key);
    const connection = this.#connections.get(key);
    if (connection === undefined) {
      throw new ChainError(`Lost the connection to ${this.config(key).name}. Try again.`);
    }
    return connection.url;
  }

  /**
   * Runs an RPC call. viem's errors quote the RPC URL, which may hold an API key, so they are
   * replaced by a message that names the network and the setting instead.
   */
  async #call<T>(key: string, what: string, call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof ChainError || error instanceof RevertedError) {
        throw error;
      }
      const reason = revertReason(error);
      if (reason !== undefined) {
        throw new RevertedError(reason);
      }
      const { envVar, name, fork } = this.config(key);
      if (isRateLimited(error)) {
        throw new ChainError(
          fork === undefined
            ? `The RPC for ${name} is limiting requests and failed while ${what}. Wait a minute, or set ${envVar} in .env to your own RPC.`
            : `The RPC that ${name} copies from is limiting requests and failed while ${what}. Wait a minute, or set ${fork.sourceEnvVar} in .env to your own RPC and restart the fork.`,
        );
      }
      throw new ChainError(
        `The RPC for ${name} failed while ${what}. Try again, or check ${envVar} in .env.`,
      );
    }
  }

  /**
   * Runs `use` with the network's client. RPC failures become a message without the URL; a revert
   * becomes a RevertedError with the contract's reason.
   */
  async rpc<T>(key: string, what: string, use: (client: PublicClient) => Promise<T>): Promise<T> {
    const client = await this.client(key);
    return this.#call(key, what, () => use(client));
  }

  /** The link to a transaction on the network's explorer, if it has one. */
  explorerTx(key: string, hash: string): string | undefined {
    // Not through `config`: a mainnet transaction stays in the history while mainnet is off.
    const explorer = rpcConfig(key)?.explorer;
    return explorer === undefined ? undefined : `${explorer}/tx/${hash}`;
  }

  /**
   * The exchange of a network, after checking its contracts there once. Hilo never swaps through an
   * address that turned out empty, or a router that belongs to something else.
   */
  dex(key: string): Promise<V3Deployment> {
    let checked = this.#dexes.get(key);
    if (checked === undefined) {
      const { name } = this.config(key);
      const deployment = V3_DEXES[this.config(key).key];
      checked =
        deployment === undefined
          ? Promise.reject(new ChainError(noExchangeMessage(key)))
          : this.rpc(key, `checking the ${deployment.venue} contracts`, (client) =>
              deploymentProblem(client, deployment),
            ).then((problem) => {
              if (problem !== undefined) {
                throw new WrongDeploymentError(
                  `${deployment.venue} on ${name} is not what Hilo expects (${problem}), so Hilo will not swap there.`,
                );
              }
              return deployment;
            });
      this.#dexes.set(key, checked);
      // Retried on the next use if the RPC was down; a wrong deployment stays refused.
      checked.catch((error: unknown) => {
        if (!(error instanceof WrongDeploymentError)) {
          this.#dexes.delete(key);
        }
      });
    }
    return checked;
  }

  async balanceOf(owner: Address, token: EvmTokenRef): Promise<Amount> {
    const key = this.keyOf(token.chainId);
    const client = await this.client(key);
    const raw = await this.#call(key, "reading a balance", () =>
      token.address === "native"
        ? client.getBalance({ address: owner })
        : client.readContract({
            address: token.address,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [owner],
          }),
    );
    return { raw, decimals: token.decimals, token };
  }

  async tokenInfo(key: string, address: Address | "native"): Promise<EvmTokenRef> {
    if (address === "native") {
      return nativeToken(this.config(key).chainId);
    }
    const client = await this.client(key);
    const code = await this.#call(key, "reading a token", () => client.getCode({ address }));
    if (code === undefined || code === "0x") {
      throw new ChainError(this.#notAToken(key, address));
    }
    const read = <T extends "symbol" | "decimals">(functionName: T) =>
      client.readContract({ address, abi: erc20Abi, functionName });
    try {
      const [symbol, decimals] = await Promise.all([read("symbol"), read("decimals")]);
      return { family: "evm", chainId: this.config(key).chainId, address, symbol, decimals };
    } catch (error) {
      if (revertReason(error) === undefined && !isEmptyAnswer(error)) {
        // Not the contract's answer but a failed request: `#call` words it.
        return await this.#call(key, "reading a token", () => Promise.reject(asError(error)));
      }
      throw new ChainError(
        `The contract at ${address} on ${this.config(key).name} is not a token. Check the address.`,
      );
    }
  }

  /** Most often the address is right, but for another network: say which one if Hilo knows it. */
  #notAToken(key: string, address: Address): string {
    const { name, key: chain } = this.config(key);
    const known = knownStablecoin(address);
    const here = STABLECOINS[chain];
    const hint =
      known === undefined
        ? "Tokens have a different address on each network."
        : `It is ${known.token.symbol} on ${requireNetwork(known.network).name}.${here === undefined ? "" : ` On ${name}, ${here.symbol} is ${here.address}.`}`;
    return `${address} is not a token on ${name}. ${hint}`;
  }

  /** Gives a wallet native coin on a local fork. Refuses anything that is not anvil. */
  async fundOnFork(key: string, owner: Address, coins: string): Promise<string> {
    const { fork, name } = this.config(key);
    if (fork === undefined) {
      throw new ChainError(`${name} is a real network: Hilo can only add play money on a fork.`);
    }
    const client = await this.client(key);
    const version = await this.#call(key, "checking the fork", () =>
      client.request({ method: "web3_clientVersion" }),
    );
    if (!version.toLowerCase().startsWith("anvil")) {
      throw new ChainError("The fork RPC is not anvil, so it cannot be funded.");
    }
    const anvil = createTestClient({ mode: "anvil", transport: http(await this.#url(key)) });
    await this.#call(key, "funding a wallet", () =>
      anvil.setBalance({ address: owner, value: parseEther(coins) }),
    );
    return formatAmount(await this.balanceOf(owner, nativeToken(this.config(key).chainId)));
  }

  /** The network key for a chain ID the runner may use, or a readable refusal. */
  keyOf(chainId: number): string {
    const found = supportedChains().find((config) => config.chainId === chainId);
    if (found === undefined) {
      throw new ChainError(
        `${findChain(chainId)?.name ?? `Chain ${String(chainId)}`} is not an EVM network Hilo can use.`,
      );
    }
    return found.key;
  }
}
