import { reasonOf, type WalletRemovals } from "../wallets/wallet-removals";
import type { ChainClients, SolanaClients } from "@hilo/chain";
import {
  HiloError,
  NO_EVM_BUNDLES,
  SystemClock,
  type BundleHost,
  type CapabilityHost,
  type HostCapabilities,
  type StepHandle,
} from "@hilo/engine";
import {
  chainKeyOf,
  findChain,
  offOnMainnet,
  vaultOfNetwork,
  type ChainRef,
  type TokenRef,
  type VaultKind,
  type WalletRef,
} from "@hilo/graph";
import { solanaAddress } from "./solana-values";
import { evmAddress, evmToken } from "./evm-values";
import type { HiloDatabase } from "../db/database";
import { getSetting, setSetting } from "../db/settings";
import type { ConfirmationBroker } from "../tx/confirmations";
import type { WalletRow, WalletService } from "../wallets/wallet-service";
import { TELEGRAM_SETUP, type Notifier } from "../notify/telegram";
import type { TokenSafety } from "../safety/token-safety";
import type { OnchainActions } from "./onchain";
import type { SolanaActions } from "./solana-onchain";
import type { SolanaSwaps } from "./solana-swaps";
import type { TokenActions } from "../tokens/token-actions";
import type { SolanaBundles } from "../tx/solana-bundles";
import type { RunnerMode } from "./run-manager";

function toRef(row: WalletRow): WalletRef {
  return row.family === "solana"
    ? { family: "solana", id: row.id, address: row.address, label: row.label }
    : { family: "evm", id: row.id, address: row.address, label: row.label };
}

/**
 * Capabilities for runs in the runner. Every write goes through `OnchainActions`, and from there
 * through the pre-flight pipeline (validate, simulate, limits, confirmation, sign, journal).
 */
export class RunnerHost implements CapabilityHost {
  readonly clock = new SystemClock();

  get bundles(): BundleHost {
    return this.solanaBundles;
  }

  constructor(
    private readonly mode: RunnerMode,
    private readonly db: HiloDatabase,
    private readonly wallets: WalletService,
    private readonly chains: ChainClients,
    private readonly solana: SolanaClients,
    private readonly actions: OnchainActions,
    private readonly solanaActions: SolanaActions,
    private readonly solanaSwaps: SolanaSwaps,
    private readonly tokenActions: TokenActions,
    private readonly solanaBundles: SolanaBundles,
    private readonly removals: WalletRemovals,
    private readonly broker: ConfirmationBroker,
    private readonly safety: TokenSafety,
    private readonly notifier: Notifier,
    /** Whether a run was started by a schedule (nobody is there to answer). */
    private readonly scheduled: (runId: string) => boolean = () => false,
  ) {}

  /** The vault whose wallets this run uses: a run never mixes the two (ADR-0028). */
  get #vault(): VaultKind {
    return vaultOfNetwork(this.mode);
  }

  #wallet(id: string): WalletRow {
    const wallet = this.wallets.get(id);
    if (wallet.vault !== this.#vault) {
      throw new HiloError(
        "unknown-wallet",
        `${wallet.label} is a ${wallet.vault} wallet, and a ${this.mode} run uses ${this.#vault} wallets only. Choose another wallet in the block.`,
      );
    }
    return wallet;
  }

  #checkNetwork(chainKey: string): void {
    const chain = findChain(chainKey);
    if (chain?.network !== this.mode) {
      throw new HiloError(
        "node-failed",
        `This is a ${this.mode} run, but the block uses ${chain?.name ?? chainKey}.`,
      );
    }
  }

  forStep(step: StepHandle): HostCapabilities {
    const check = (value: ChainRef | TokenRef): void => {
      // A token names its network by chain ID (EVM) or key (Solana); a network by its key.
      this.#checkNetwork("symbol" in value ? chainKeyOf(value) : value.key);
    };
    const checkWrite = (chain: ChainRef): void => {
      check(chain);
      if (step.bundle !== undefined && chain.family !== "solana") {
        throw new HiloError("bad-value", NO_EVM_BUNDLES);
      }
    };
    /** What the first mainnet version leaves out (ADR-0028 §B5); validation says it first. */
    const checkOffered = (what: string): void => {
      if (this.mode === "mainnet") {
        throw new HiloError("bad-value", offOnMainnet(what));
      }
    };
    return {
      bundle: {
        send: async (request) => {
          checkOffered("Bundle");
          check(request.tip.token);
          return this.solanaBundles.send(step, request);
        },
      },
      wallets: {
        list: () => Promise.resolve(this.wallets.inVault(this.#vault).map(toRef)),
        // Inside a promise, so that a refusal rejects instead of throwing.
        get: async (id) => Promise.resolve(toRef(this.#wallet(id))),
        create: (label, family) => {
          // Once per step: a resumed run gets the wallet it already created.
          const key = `run-wallet:${step.runId}:${step.stepKey}`;
          const known = getSetting(this.db, key);
          if (known !== undefined) {
            return Promise.resolve(toRef(this.wallets.get(known)));
          }
          step.beginIrreversible();
          const wallet = this.wallets.create(label, family, this.#vault);
          setSetting(this.db, key, wallet.id);
          return Promise.resolve(toRef(wallet));
        },
        remove: async (wallet) => {
          // Removing is reversible and signs nothing, so it needs no confirmation (ADR-0025).
          if (this.wallets.archived().some(({ id }) => id === wallet.id)) {
            return { removed: true, reason: `${wallet.label} was already removed.` };
          }
          const row = this.#wallet(wallet.id);
          const review = await this.removals.remove(row.id);
          return {
            removed: review.removed,
            reason: review.removed
              ? `Removed ${row.label} from Hilo. Restore it any time under Wallets › Removed wallets.`
              : reasonOf(row, review),
          };
        },
        balanceOf: async (owner, token) => {
          check(token);
          return token.family === "solana"
            ? this.solana.balanceOf(solanaAddress(owner), token)
            : this.chains.balanceOf(evmAddress(owner), evmToken(token));
        },
      },
      chain: {
        tokenInfo: async (chain, address) => {
          check(chain);
          if (chain.family === "solana") {
            return this.solana.tokenInfo(
              chain.key,
              address === "native" ? "native" : solanaAddress(address),
            );
          }
          return this.chains.tokenInfo(
            chain.key,
            address === "native" ? "native" : evmAddress(address),
          );
        },
        transfer: async (request) => {
          checkWrite(request.chain);
          return request.chain.family === "solana"
            ? this.solanaActions.transfer(step, request)
            : this.actions.transfer(step, request);
        },
        approve: async (request) => {
          checkWrite(request.chain);
          return this.actions.approve(step, request);
        },
      },
      dex: {
        swap: async (request) => {
          checkWrite(request.chain);
          return request.chain.family === "solana"
            ? this.solanaSwaps.swap(step, request)
            : this.actions.swap(step, request);
        },
        sellBatch: async (request) => {
          checkWrite(request.chain);
          return request.chain.family === "solana"
            ? this.solanaSwaps.sellBatch(step, request)
            : this.actions.sellBatch(step, request);
        },
        price: async (token, quote) => {
          check(token);
          return token.family === "solana"
            ? this.solanaSwaps.price(token, quote)
            : this.actions.price(token, quote);
        },
      },
      tokens: {
        create: async (request) => {
          checkOffered("Create Token");
          checkWrite(request.chain);
          return this.tokenActions.create(step, request);
        },
        mintTo: async (request) => {
          checkOffered("Mint To");
          checkWrite(request.chain);
          return this.tokenActions.mintTo(step, request);
        },
        revokeAuthority: async (request) => {
          checkOffered("Revoke Authority");
          checkWrite(request.chain);
          return this.tokenActions.revokeAuthority(step, request);
        },
        status: async (token) => {
          check(token);
          return this.tokenActions.status(token);
        },
        holdings: async (owner, chain) => {
          check(chain);
          return this.tokenActions.holdings(owner, chain);
        },
        graduate: async (request) => {
          checkOffered("Graduate Token");
          checkWrite(request.chain);
          return this.tokenActions.graduate(step, request);
        },
      },
      safety: {
        checkToken: async (token) => {
          check(token);
          return this.safety.check(token, step.signal);
        },
      },
      confirm: {
        request: (request) => {
          if (this.scheduled(step.runId)) {
            step.emit({
              type: "log",
              level: "warn",
              message: `Nobody is asked during a scheduled run, so "${request.title}" counts as declined.`,
            });
            return Promise.resolve(false);
          }
          return this.broker.ask({
            runId: step.runId,
            title: request.title,
            lines: Object.entries(request.details),
            signal: step.signal,
          });
        },
      },
      notify: {
        // A notification never stops a run: a missing setup or a failed send is a warning.
        send: async (message) => {
          // Once per step: a resumed run does not send the same message again.
          const key = `run-notified:${step.runId}:${step.stepKey}`;
          if (getSetting(this.db, key) !== undefined) {
            return;
          }
          if (!this.notifier.configured) {
            step.emit({
              type: "log",
              level: "warn",
              message: `Not sent (${TELEGRAM_SETUP}) Message: ${message}`,
            });
            return;
          }
          step.beginIrreversible();
          setSetting(this.db, key, "sent");
          try {
            await this.notifier.send(message);
            step.emit({ type: "log", level: "info", message: `Sent to Telegram: ${message}` });
          } catch (error) {
            step.emit({
              type: "log",
              level: "warn",
              message: `Not sent: ${error instanceof Error ? error.message : String(error)}`,
            });
          }
        },
      },
    };
  }
}
