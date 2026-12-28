import type { SolanaActions } from "../runs/solana-onchain";
import type { VaultReset } from "../wallets/vault-reset";
import type { WalletRemovals } from "../wallets/wallet-removals";
import type { ChainClients, SolanaClients } from "@hilo/chain";
import type { HiloDatabase } from "../db/database";
import type { ScriptStore } from "../db/script-store";
import type { EventHub } from "../events/hub";
import type { Keystore } from "../keystore/keystore";
import type { Vaults } from "../keystore/vaults";
import type { OnchainActions } from "../runs/onchain";
import type { Notifier } from "../notify/telegram";
import type { RunManager } from "../runs/run-manager";
import type { Policies } from "../policies/policies";
import type { PolicyNews } from "../policies/policy-news";
import type { RuleService } from "../policies/rule-service";
import type { Rules } from "../policies/rules";
import type { Grants } from "../schedules/grants";
import type { Scheduler } from "../schedules/scheduler";
import type { EmergencyStop } from "../safety/emergency-stop";
import type { ConfirmationBroker } from "../tx/confirmations";
import type { SpendingLimits } from "../tx/limits";
import type { SolanaPipeline } from "../tx/solana-pipeline";
import type { TxPipeline } from "../tx/pipeline";
import type { MetadataStore } from "../tokens/metadata-store";
import type { WalletService } from "../wallets/wallet-service";
import type { RunnerConfig } from "../config";
import type { RunnerAuth } from "./auth";

/** Everything the routes use. Built once in main.ts, or by tests. */
export interface RunnerContext {
  readonly config: RunnerConfig;
  readonly auth: RunnerAuth;
  readonly db: HiloDatabase;
  /** The development vault. */
  readonly keystore: Keystore;
  /** Both vaults: what signs for a network, and whose password a request needs. */
  readonly vaults: Vaults;
  readonly wallets: WalletService;
  readonly scripts: ScriptStore;
  readonly chains: ChainClients;
  readonly solana: SolanaClients;
  /** Whether JUPITER_API_KEY is set: the editor says so, never its value. */
  readonly jupiterKey: boolean;
  readonly hub: EventHub;
  readonly runs: RunManager;
  readonly broker: ConfirmationBroker;
  readonly pipeline: TxPipeline;
  readonly solanaPipeline: SolanaPipeline;
  readonly limits: SpendingLimits;
  readonly actions: OnchainActions;
  readonly solanaActions: SolanaActions;
  readonly removals: WalletRemovals;
  readonly metadata: MetadataStore;
  readonly emergency: EmergencyStop;
  readonly notifier: Notifier;
  readonly policies: Policies;
  readonly rules: Rules;
  readonly ruleService: RuleService;
  readonly policyNews: PolicyNews;
  readonly grants: Grants;
  readonly scheduler: Scheduler;
  readonly vaultReset: VaultReset;
}
