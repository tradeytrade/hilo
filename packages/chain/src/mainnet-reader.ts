import { findChain, type SolanaAddress } from "@hilo/graph";
import {
  createSolanaRpc,
  address as solanaAddress,
  type Rpc,
  type SolanaRpcApi,
} from "@solana/kit";
import { createPublicClient, erc20Abi, http, type Address, type PublicClient } from "viem";
import { ChainError, isRateLimited } from "./errors";
import { rpcConfig } from "./rpc-config";
import { MAINNET_GENESIS_HASH, solanaRpcConfig } from "./solana/solana-rpc-config";
import { listTokenAccounts, type TokenAccount } from "./solana/token-accounts";

const TIMEOUT_MS = 20_000;

/** Where a mainnet is read from: a setting, and its public default. */
export interface MainnetSource {
  readonly key: string;
  readonly name: string;
  readonly envVar: string;
  readonly defaultUrl: string;
}

/** The read-only source of a mainnet: the variable and public default its fork reads from too. */
export function mainnetSource(key: string): MainnetSource | undefined {
  const config = rpcConfig(key) ?? solanaRpcConfig(key);
  return config?.network === "mainnet"
    ? { key, name: config.name, envVar: config.envVar, defaultUrl: config.defaultUrl }
    : undefined;
}

/**
 * Reads balances on mainnet, and nothing else (ADR-0025 §5). It has no method that sends, simulates
 * or signs: development wallets have the same addresses on mainnet, and this is how Hilo notices
 * real money there before a wallet is removed. Each RPC proves its chain before it is used, and its
 * errors never quote the URL, which may hold an API key.
 */
export class MainnetReader {
  readonly #env: Readonly<Record<string, string | undefined>>;
  readonly #evm = new Map<string, Promise<PublicClient>>();
  readonly #solana = new Map<string, Promise<Rpc<SolanaRpcApi>>>();

  constructor(env: Readonly<Record<string, string | undefined>>) {
    this.#env = env;
  }

  #source(key: string): MainnetSource & { readonly url: string } {
    const source = mainnetSource(key);
    if (source === undefined) {
      throw new ChainError(`${key} is not a mainnet Hilo can read.`);
    }
    const set = this.#env[source.envVar];
    return { ...source, url: set === undefined || set === "" ? source.defaultUrl : set };
  }

  async #read<T>(key: string, what: string, read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (error instanceof ChainError) {
        throw error;
      }
      const { name, envVar } = this.#source(key);
      throw new ChainError(
        isRateLimited(error)
          ? `The RPC for ${name} is limiting requests and failed while ${what}. Wait a minute, or set ${envVar} in .env to your own RPC.`
          : `The RPC for ${name} failed while ${what}. Try again, or check ${envVar} in .env.`,
      );
    }
  }

  #evmClient(key: string): Promise<PublicClient> {
    let client = this.#evm.get(key);
    if (client === undefined) {
      const { url, name, envVar } = this.#source(key);
      const chain = findChain(key);
      const chainId = chain?.family === "evm" ? chain.chainId : undefined;
      const created = createPublicClient({ transport: http(url, { retryCount: 2 }) });
      client = this.#read(key, "checking which network it serves", () => created.getChainId()).then(
        (served) => {
          if (served !== chainId) {
            throw new ChainError(
              `${envVar} serves chain ${String(served)}, not ${name} (${String(chainId)}). Check it in .env.`,
            );
          }
          return created;
        },
      );
      // A failed check is tried again next time, not remembered.
      client.catch(() => this.#evm.delete(key));
      this.#evm.set(key, client);
    }
    return client;
  }

  #solanaRpc(key: string): Promise<Rpc<SolanaRpcApi>> {
    let rpc = this.#solana.get(key);
    if (rpc === undefined) {
      const { url, envVar } = this.#source(key);
      const created = createSolanaRpc(url);
      rpc = this.#read(key, "checking which network it serves", () =>
        created.getGenesisHash().send({ abortSignal: AbortSignal.timeout(TIMEOUT_MS) }),
      ).then((hash) => {
        if (hash !== MAINNET_GENESIS_HASH) {
          throw new ChainError(`${envVar} does not serve Solana mainnet. Check it in .env.`);
        }
        return created;
      });
      rpc.catch(() => this.#solana.delete(key));
      this.#solana.set(key, rpc);
    }
    return rpc;
  }

  /** An EVM address's native coin, raw. */
  async evmNative(key: string, owner: Address): Promise<bigint> {
    const client = await this.#evmClient(key);
    return this.#read(key, "reading a balance", () => client.getBalance({ address: owner }));
  }

  /** An EVM address's balance of an ERC-20, raw. Not a token, or not deployed there: 0. */
  async evmToken(key: string, owner: Address, token: Address): Promise<bigint> {
    const client = await this.#evmClient(key);
    const code = await this.#read(key, "reading a token", () => client.getCode({ address: token }));
    if (code === undefined || code === "0x") {
      return 0n;
    }
    return this.#read(key, "reading a token balance", () =>
      client.readContract({
        address: token,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [owner],
      }),
    );
  }

  /** An ERC-20's decimals. */
  async evmDecimals(key: string, token: Address): Promise<number> {
    const client = await this.#evmClient(key);
    return this.#read(key, "reading a token", () =>
      client.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }),
    );
  }

  /** A Solana address's SOL, in lamports. */
  async solanaNative(owner: SolanaAddress): Promise<bigint> {
    const rpc = await this.#solanaRpc("solana");
    return this.#read("solana", "reading a balance", async () => {
      const { value } = await rpc
        .getBalance(solanaAddress(owner))
        .send({ abortSignal: AbortSignal.timeout(TIMEOUT_MS) });
      return value;
    });
  }

  /** Every token account a Solana address owns on mainnet, empty ones included. */
  async solanaTokenAccounts(owner: SolanaAddress): Promise<TokenAccount[]> {
    const rpc = await this.#solanaRpc("solana");
    return this.#read("solana", "listing token accounts", () =>
      listTokenAccounts(rpc, owner, () => ({ abortSignal: AbortSignal.timeout(TIMEOUT_MS) })),
    );
  }
}
