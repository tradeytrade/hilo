import { rpcConfig, solanaRpcConfig } from "@hilo/chain";
import {
  CHAIN_FAMILIES,
  VAULT_KINDS,
  KNOWN_CHAINS,
  encodeValue,
  findChain,
  formatAmount,
  nativeToken,
  networkOfChain,
  scaledCoins,
  vaultOfChain,
  vaultOfNetwork,
  STABLECOINS,
  type Amount,
  type ChainInfo,
  type ChainKey,
} from "@hilo/graph";
import type { FastifyInstance } from "fastify";
import type { Address } from "viem";
import { z } from "zod";
import type { RunnerContext } from "../context";
import { RequestError } from "../errors";
import { UNKNOWN_TOKENS_NOTE } from "../../wallets/wallet-check";
import { reasonOf, type RemovalReview } from "../../wallets/wallet-removals";
import { evmWallets, solanaWallets, type WalletRow } from "../../wallets/wallet-service";

function zeroSol(chain: string): Amount {
  const token = nativeToken(chain);
  return { raw: 0n, decimals: token.decimals, token };
}

/** Where the editor puts an address in an explorer link. */
const ADDRESS_SLOT = "{address}";

const Label = z.object({ label: z.string() });
const NewWallet = Label.extend({
  family: z.enum(CHAIN_FAMILIES).default("evm"),
  vault: z.enum(VAULT_KINDS).default("development"),
});
const ChainQuery = z.object({ chain: z.string() });
/** Where the rent of closed token accounts goes: another of the person's wallets. */
const CloseAccounts = z.object({ chain: z.literal("solana-devnet"), rentTo: z.string().min(1) });
/** Which EVM fork; a Solana wallet has only one. */
const Funding = z.object({ chain: z.string().default("anvil-base-fork") });
/** Play money on a fork, in ETH; other coins are scaled (ADR-0024). */
const PLAY_MONEY = 10;

export function walletRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  const { wallets, chains, solana, removals, hub } = ctx;
  const writeProblem = ({ family, key }: ChainInfo): string | undefined =>
    (family === "solana" ? solana : chains).writeProblem(key);

  /** Who serves a Solana network, never its URL: the editor suggests a key for a public one. */
  const endpointView = (key: string) => {
    const { kind, envVar, upstream } = solana.endpoint(key);
    return {
      kind,
      envVar,
      ...(upstream === undefined ? {} : { upstream }),
      jupiterKey: ctx.jupiterKey,
    };
  };

  /** A review as the editor shows it: the rules, the per-network results and one sentence. */
  const shown = (wallet: WalletRow, review: RemovalReview) => ({
    ...review,
    reason: reasonOf(wallet, review),
    note: wallet.family === "evm" ? UNKNOWN_TOKENS_NOTE : undefined,
  });

  app.get("/api/v1/wallets", () => ({ wallets: wallets.list(), archived: wallets.archived() }));

  /** Whether a wallet can be removed, from what is known without reading networks (ADR-0025). */
  app.get<{ Params: { id: string } }>("/api/v1/wallets/:id/removal", (request) => {
    const wallet = wallets.get(request.params.id);
    return shown(wallet, removals.cached(wallet.id));
  });

  /** Reads every network of the wallet's family now: a few seconds. */
  app.post<{ Params: { id: string } }>("/api/v1/wallets/:id/removal/check", async (request) => {
    const wallet = wallets.get(request.params.id);
    return shown(wallet, await removals.review(wallet.id, { fresh: true }));
  });

  /** Removes (archives) a wallet if every rule passes, reading the networks again first. */
  app.post<{ Params: { id: string } }>("/api/v1/wallets/:id/archive", async (request) => {
    const wallet = wallets.get(request.params.id);
    const result = await removals.remove(wallet.id);
    return { ...shown(wallet, result), removed: result.removed };
  });

  /** Brings a removed wallet back, with the same index and address. */
  app.post<{ Params: { id: string } }>("/api/v1/wallets/:id/restore", (request) =>
    wallets.restore(request.params.id),
  );

  /**
   * Closes a Solana wallet's empty token accounts on Devnet, sending their rent to another wallet.
   * It waits for a confirmation in the editor, so it runs in the background like Revoke.
   */
  app.post<{ Params: { id: string } }>(
    "/api/v1/wallets/:id/close-token-accounts",
    async (request, reply) => {
      const wallet = wallets.getSolana(request.params.id);
      const { chain, rentTo } = CloseAccounts.parse(request.body);
      wallets.getSolana(rentTo);
      const what = `Closing ${wallet.label}'s empty token accounts`;
      ctx.solanaActions.closeEmptyAccounts(chain, wallet.id, rentTo).then(
        ({ closed, left }) => {
          removals.forget(wallet.id);
          hub.broadcast({ type: "wallets" });
          hub.broadcast({
            type: "notice",
            chain,
            level: "info",
            message: `Closed ${String(closed)} empty token account${closed === 1 ? "" : "s"} of ${wallet.label}.${left > 0 ? ` ${String(left)} more remain: close again.` : ""}`,
          });
        },
        (error: unknown) => {
          const message =
            error instanceof Error && error.name !== "Error" ? error.message : "it failed.";
          hub.broadcast({ type: "notice", level: "warn", message: `${what}: ${message}`, chain });
        },
      );
      return reply.status(202).send({ started: true });
    },
  );

  app.post("/api/v1/wallets", (request) => {
    const { label, family, vault } = NewWallet.parse(request.body);
    return wallets.create(label, family, vault);
  });

  app.patch<{ Params: { id: string } }>("/api/v1/wallets/:id", (request) =>
    wallets.rename(request.params.id, Label.parse(request.body).label),
  );

  /**
   * Networks the runner can reach. `addressUrl` is an explorer link with a slot for the address;
   * `faucetUrl` is where a testnet gives coins away; `needs` is why a mainnet cannot be used yet.
   * Mainnets are listed only with HILO_ENABLE_MAINNET=true.
   */
  app.get("/api/v1/chains", () => ({
    chains: KNOWN_CHAINS.flatMap((chain) => {
      if (vaultOfNetwork(chain.network) === "mainnet" && !ctx.config.mainnetEnabled) {
        return [];
      }
      const base = {
        key: chain.key,
        name: chain.name,
        network: chain.network,
        family: chain.family,
        needs: writeProblem(chain) ?? null,
      };
      if (chain.family === "solana") {
        return solanaRpcConfig(chain.key) === undefined
          ? []
          : [
              {
                ...base,
                addressUrl: solana.explorerAddress(chain.key, ADDRESS_SLOT),
                faucetUrl: chain.network === "testnet" ? "https://faucet.solana.com" : null,
                endpoint: endpointView(chain.key),
              },
            ];
      }
      const config = rpcConfig(chain.key);
      const site = config?.explorer;
      return config === undefined
        ? []
        : [
            {
              ...base,
              addressUrl: site === undefined ? null : `${site}/address/${ADDRESS_SLOT}`,
              faucetUrl: config.faucet ?? null,
            },
          ];
    }),
  }));

  /** The local forks that answer right now, so the editor can mark the ones to start. */
  app.get("/api/v1/chains/running", async () => {
    const answers = await Promise.all(
      KNOWN_CHAINS.filter(({ network }) => network === "fork").map(({ key, family }) => {
        const asked: Promise<unknown> =
          family === "solana"
            ? solana.rpc(key, "checking that it runs", (rpc) => rpc.getHealth().send())
            : chains.rpc(key, "checking that it runs", (client) => client.getChainId());
        return asked.then(
          () => [key],
          () => [],
        );
      }),
    );
    return { running: answers.flat() };
  });

  /**
   * Balances of the wallets that can use the network (its family and its vault): its native coin and, on Solana, its tokens.
   * On EVM there is no list of what a wallet holds, so it shows the network's stablecoin when some
   * is held (what "Buy USDC" bought).
   */
  app.get("/api/v1/wallets/balances", async (request) => {
    const { chain } = ChainQuery.parse(request.query);
    const usable = wallets.inVault(vaultOfChain(chain) ?? "development");
    if (findChain(chain)?.family === "solana") {
      const owned = solanaWallets(usable);
      // One request for every wallet's SOL; tokens per wallet. Kept a few seconds (SolanaClients).
      const read = await solana.walletBalances(
        chain,
        owned.map(({ address }) => address),
      );
      const balances = owned.map((wallet, i) => ({
        walletId: wallet.id,
        balance: encodeValue({ type: "amount", value: read[i]?.sol ?? zeroSol(chain) }).value,
        // A wallet whose tokens could not be listed still shows its SOL.
        tokens: (read[i]?.tokens ?? []).map(
          (value) => encodeValue({ type: "amount", value }).value,
        ),
      }));
      const { limitedAt } = solana.endpoint(chain);
      return {
        chain,
        balances,
        // The editor says the RPC is limiting requests while this is recent.
        limitedAt: limitedAt ?? null,
      };
    }
    const token = nativeToken(chains.config(chain).chainId);
    const stablecoin = STABLECOINS[chain as ChainKey];
    const held = async (owner: Address): Promise<Amount[]> => {
      if (stablecoin === undefined || !("chainId" in stablecoin)) {
        return [];
      }
      // A stablecoin that cannot be read is left out; the native balance still shows.
      const amount = await chains.balanceOf(owner, stablecoin).catch(() => undefined);
      return amount === undefined || amount.raw === 0n ? [] : [amount];
    };
    const balances = await Promise.all(
      evmWallets(usable).map(async (wallet) => {
        const [native, tokens] = await Promise.all([
          chains.balanceOf(wallet.address, token),
          held(wallet.address),
        ]);
        return {
          walletId: wallet.id,
          balance: encodeValue({ type: "amount", value: native }).value,
          tokens: tokens.map((value) => encodeValue({ type: "amount", value }).value),
        };
      }),
    );
    return { chain, balances };
  });

  /** Gives a wallet play money on a local fork: 10 ETH, 10 SOL, 10,000 POL. Nothing is signed. */
  app.post<{ Params: { id: string } }>("/api/v1/wallets/:id/fund-on-fork", async (request) => {
    const wallet = wallets.get(request.params.id);
    const { chain } = Funding.parse(request.body ?? {});
    const network = networkOfChain(chain);
    if (wallet.vault === "mainnet") {
      throw new RequestError(400, `${wallet.label} is a mainnet wallet: it is not used on forks.`);
    }
    try {
      return {
        balance:
          wallet.family === "solana"
            ? formatAmount(await solana.fundOnFork(wallet.address))
            : await chains.fundOnFork(
                chain,
                wallet.address,
                scaledCoins(network ?? { coinScale: 1 }, PLAY_MONEY),
              ),
      };
    } catch (error) {
      throw new RequestError(400, error instanceof Error ? error.message : String(error));
    }
  });
}
