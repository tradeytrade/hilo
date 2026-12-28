import { ChainClients, JupiterClient, SolanaClients, MainnetReader } from "@hilo/chain";
import { KillSwitch, SystemClock } from "@hilo/engine";
import { findChain, vaultOfChain, type VaultKind } from "@hilo/graph";
import type { RunnerConfig } from "./config";
import { ensureDataDir } from "./data-dir";
import { openDatabase } from "./db/database";
import { ScriptStore } from "./db/script-store";
import { backupFlag } from "./db/settings";
import { EventHub } from "./events/hub";
import { RunnerAuth } from "./http/auth";
import { Sessions } from "./http/sessions";
import type { RunnerContext } from "./http/context";
import {
  Keystore,
  MAINNET_AUTO_LOCK_MS,
  type KeystoreOptions,
  type KnownWallet,
} from "./keystore/keystore";
import { Vaults } from "./keystore/vaults";
import { MIGRATIONS_DIR } from "./paths";
import { OnchainActions } from "./runs/onchain";
import { SolanaActions } from "./runs/solana-onchain";
import { SolanaSwaps } from "./runs/solana-swaps";
import { ConfirmationBroker } from "./tx/confirmations";
import { SpendingLimits } from "./tx/limits";
import { NonceManager } from "./tx/nonce-manager";
import { TxPipeline } from "./tx/pipeline";
import { SolanaBundles } from "./tx/solana-bundles";
import { SolanaPipeline, type SolanaWalletOfIntent } from "./tx/solana-pipeline";
import { KitSolanaTxChain, type SolanaTxChain } from "./tx/solana-tx-chain";
import { ViemTxChain, type TxChain } from "./tx/tx-chain";
import { TxStore } from "./tx/tx-store";
import { EmergencyStop } from "./safety/emergency-stop";
import { Policies } from "./policies/policies";
import { RuleGate } from "./policies/rule-gate";
import { RuleService } from "./policies/rule-service";
import { Rules } from "./policies/rules";
import { PolicyNews } from "./policies/policy-news";
import { walletsOfPolicy } from "./policies/policy-wallets";
import { Grants } from "./schedules/grants";
import { Scheduler } from "./schedules/scheduler";
import { TokenSafety } from "./safety/token-safety";
import { TelegramNotifier, type Notifier } from "./notify/telegram";
import { MetadataStore } from "./tokens/metadata-store";
import { MeteoraLaunchpad } from "./tokens/meteora-launchpad";
import { MeteoraProvider } from "./tokens/meteora-provider";
import { NativeProvider } from "./tokens/native-provider";
import { PumpLaunchpad } from "./tokens/pump-launchpad";
import { PumpProvider } from "./tokens/pump-provider";
import { Dollars } from "./prices/dollars";
import { SolanaPrices } from "./prices/solana-prices";
import { SwapRouter } from "./tokens/swap-router";
import { TokenActions } from "./tokens/token-actions";
import { RunManager } from "./runs/run-manager";
import { RunnerHost } from "./runs/runner-host";
import { WalletService } from "./wallets/wallet-service";
import { WalletChecker, historyTokens, liveReads, type BalanceReads } from "./wallets/wallet-check";
import { VaultReset } from "./wallets/vault-reset";
import { WalletRemovals, type ScheduleUse } from "./wallets/wallet-removals";

export interface CreatedContext extends RunnerContext {
  close: () => void;
}

/** Wires the runner together. `env` supplies RPC URLs; tests pass their own. */
export function createContext(
  config: RunnerConfig,
  env: Readonly<Record<string, string | undefined>>,
  keystoreOptions: Partial<KeystoreOptions> = {},
  txOptions: {
    readonly chain?: (chains: ChainClients) => TxChain;
    readonly solanaChain?: SolanaTxChain;
    readonly jupiter?: JupiterClient;
    /** Tests replace what the removal check reads (ADR-0025). */
    readonly reads?: BalanceReads;
    readonly pollMs?: number;
    /** Tests replace Telegram. */
    readonly notifier?: Notifier;
    /** Tests replace the dollar prices. */
    readonly dollars?: Pick<Dollars, "valueOf">;
  } = {},
): CreatedContext {
  const dir = ensureDataDir(config.dataDir);
  const db = openDatabase(dir, MIGRATIONS_DIR);
  const hub = new EventHub();
  // Set once the wallet service exists; each keystore checks every vault it opens against it.
  let savedWallets: (kind: VaultKind) => readonly KnownWallet[] = () => [];
  const keystore: Keystore = new Keystore({
    dir,
    backupFlag: backupFlag(db),
    autoLockMs: config.autoLockMinutes * 60_000,
    knownWallets: () => savedWallets("development"),
    otherWallets: () => savedWallets("mainnet"),
    opensOther: (password) => mainnetKeystore.opensWith(password),
    onLock: (reason) => {
      if (reason === "manual") {
        // The keystore already wiped the keys; this pauses the grants and their schedules.
        policies.pauseAll("The vault was locked by hand.", "development");
      }
      hub.broadcast({ type: "keystore", status: keystore.status() });
    },
    ...keystoreOptions,
  });
  const mainnetKeystore: Keystore = new Keystore({
    dir,
    backupFlag: backupFlag(db, "mainnet"),
    autoLockMs: Math.min(config.autoLockMinutes * 60_000, MAINNET_AUTO_LOCK_MS),
    knownWallets: () => savedWallets("mainnet"),
    otherWallets: () => savedWallets("development"),
    opensOther: (password) => keystore.opensWith(password),
    onLock: (reason) => {
      if (reason === "manual") {
        policies.pauseAll("The vault was locked by hand.", "mainnet");
      }
      hub.broadcast({ type: "keystore", status: mainnetKeystore.status() });
    },
    ...keystoreOptions,
    kind: "mainnet",
  });
  const vaults: Vaults = new Vaults(keystore, mainnetKeystore);
  const scripts = new ScriptStore(db);
  const wallets = new WalletService(db, vaults, () => {
    hub.broadcast({ type: "wallets" });
  });
  const policies = new Policies(
    vaults,
    db,
    (policy) => walletsOfPolicy(policy, wallets),
    () => {
      hub.broadcast({ type: "auto-signing" });
    },
  );
  const grants = new Grants(policies);
  savedWallets = (kind) => wallets.everyWallet(kind);
  const chains = new ChainClients(env);
  const solana = new SolanaClients(env);
  const store = new TxStore(db);
  const limits = new SpendingLimits(db, store);
  const broker = new ConfirmationBroker(vaults, (message) => {
    hub.broadcast(message);
  });
  const chain = txOptions.chain?.(chains) ?? new ViemTxChain(chains);
  // The EVM pipeline signs for EVM wallets only; Solana wallets have their own (ADR-0022).
  const walletOf = (id: string) => {
    const { index, address, label, vault } = wallets.getEvm(id);
    return { id, index, address, label, vault };
  };
  // The pipeline and the runs share one kill switch.
  const killSwitch = new KillSwitch();
  killSwitch.onTrip(() => {
    policies.pauseAll(`The kill switch is on: ${killSwitch.reason ?? "pressed"}.`);
  });
  const rules = new Rules(
    policies,
    (vault) =>
      new Set(
        wallets
          .inVault(vault)
          .map(({ family, address }) => (family === "evm" ? address.toLowerCase() : address)),
      ),
  );
  const ruleGate = new RuleGate(rules, {
    scriptOf: (runId) => runs.scriptOf(runId),
    routerOf: (key) =>
      chains.dex(key).then(
        ({ router: address }) => address,
        () => undefined,
      ),
    dollars: {
      valueOf: (key, amounts) => (txOptions.dollars ?? dollars).valueOf(key, amounts),
    },
  });
  const ruleService = new RuleService({
    policies,
    rules,
    wallets,
    scripts,
    chains,
    solana,
    killSwitch,
  });
  const pipeline = new TxPipeline({
    vaults,
    store,
    limits,
    broker,
    nonces: new NonceManager(
      (key, address) => chain.pendingNonce(key, address),
      (address, chainId) => store.highestNonce(address, chainId),
    ),
    chain,
    killSwitch,
    writeProblem: (key) => chains.writeProblem(key),
    grants,
    rules: ruleGate,
    wallets: (id) => {
      try {
        return walletOf(id);
      } catch {
        return undefined;
      }
    },
    ...(txOptions.pollMs === undefined ? {} : { pollMs: txOptions.pollMs }),
    onChange: (id) => {
      hub.broadcast({ type: "tx", id });
    },
  });
  const solanaPipeline = new SolanaPipeline({
    vaults,
    store,
    limits,
    broker,
    chain: txOptions.solanaChain ?? new KitSolanaTxChain(solana),
    killSwitch,
    writeProblem: (key) => solana.writeProblem(key),
    grants,
    rules: ruleGate,
    ...(txOptions.pollMs === undefined ? {} : { pollMs: txOptions.pollMs }),
    onChange: (id) => {
      // Money moved: the panel's kept balances are out of date.
      solana.forgetBalances();
      hub.broadcast({ type: "tx", id });
    },
  });
  const safety = new TokenSafety(chains);
  const notifier = txOptions.notifier ?? new TelegramNotifier(env);
  const actions = new OnchainActions(chains, pipeline, walletOf, new SystemClock());
  const solanaWalletOf = (id: string): SolanaWalletOfIntent => {
    const { index, address, label, vault } = wallets.getSolana(id);
    return { id, index, address, label, vault };
  };
  const launchpads = [new PumpLaunchpad(solana), new MeteoraLaunchpad(solana, store)];
  const jupiter = txOptions.jupiter ?? new JupiterClient(env);
  const router = new SwapRouter(solana, jupiter, solanaPipeline, launchpads);
  const solanaPrices = new SolanaPrices({
    solana,
    jupiter,
    launch: (chainKey, token) => router.launch(chainKey, token),
  });
  const dollars: Dollars = new Dollars({ chains, solana, prices: solanaPrices });
  const solanaBundles = new SolanaBundles(solanaPipeline);
  const solanaActions = new SolanaActions(solana, solanaPipeline, solanaWalletOf);
  // Set once the scheduler exists: a schedule that uses a wallet keeps it (ADR-0025 §4).
  let schedulesUsing: () => readonly ScheduleUse[] = () => [];
  const checker = new WalletChecker(
    txOptions.reads ?? liveReads(chains, solana, new MainnetReader(env)),
    (walletId) =>
      historyTokens(
        store.forWallet(walletId).map(({ chainKey, summary }) => ({
          chainKey,
          lines: summary.lines,
        })),
      ),
  );
  const removals = new WalletRemovals({
    wallets,
    checker,
    unsettled: (walletId) => store.unsettledOf(walletId),
    schedules: () => schedulesUsing(),
    onRemoved: ({ vault, address }) => {
      vaults.of(vault).releaseWallet(address);
    },
  });
  const solanaSwaps = new SolanaSwaps(solana, router, solanaPipeline, solanaWalletOf, solanaPrices);
  const host = config.host === "::1" ? "[::1]" : config.host;
  const metadata = new MetadataStore(dir, `http://${host}:${String(config.port)}/meta`);
  const tokenActions = new TokenActions(
    solana,
    solanaPipeline,
    solanaWalletOf,
    metadata,
    {
      native: new NativeProvider(solana),
      pumpfun: new PumpProvider(solana, solanaPipeline),
      meteora: new MeteoraProvider(solana, solanaPipeline, db),
    },
    launchpads,
  );
  const runs: RunManager = new RunManager(
    db,
    (mode) =>
      new RunnerHost(
        mode,
        db,
        wallets,
        chains,
        solana,
        actions,
        solanaActions,
        solanaSwaps,
        tokenActions,
        solanaBundles,
        removals,
        broker,
        safety,
        notifier,
        (runId) => grants.grantIdOf(runId) !== undefined,
      ),
    (event) => {
      hub.broadcast({ type: "run", event });
    },
    killSwitch,
    grants,
    (key) => (findChain(key)?.family === "solana" ? solana : chains).writeProblem(key),
  );
  /** For what nobody may be there to see: in the console, and on Telegram if it is set up. */
  const announce = (message: string): void => {
    hub.broadcast({ type: "notice", level: "warn", message });
    if (notifier.configured) {
      void notifier.send(`Hilo: ${message}`).catch(() => undefined);
    }
  };
  const scheduler = new Scheduler({
    limits,
    transactions: (runId) => store.list({ runId }),
    announce,
    db,
    scripts,
    wallets,
    chains,
    solana,
    runs,
    grants,
    killSwitch,
    notifier,
    publish: () => {
      hub.broadcast({ type: "schedules" });
    },
  });
  schedulesUsing = () =>
    scheduler.list().map((schedule) => ({
      scriptName: schedule.scriptName,
      walletId: schedule.request.walletId,
      graph: scripts.get(schedule.scriptId),
    }));
  const vaultReset = new VaultReset({
    db,
    keystore,
    wallets,
    checker,
    activeRuns: () => runs.activeIn("development"),
    unsettled: () =>
      store.unsettled().filter(({ chainKey }) => vaultOfChain(chainKey) !== "mainnet").length,
    schedules: {
      count: () => scheduler.count("development"),
      removeAll: (reason) => {
        scheduler.removeAll(reason, "development");
      },
    },
    endGrants: (reason) => {
      policies.endAll(reason, "development");
    },
    onReset: () => {
      removals.forgetAll();
      hub.broadcast({ type: "vault-reset" });
      hub.broadcast({ type: "keystore", status: keystore.status() });
      hub.broadcast({ type: "wallets" });
    },
  });
  const emergency = new EmergencyStop(db, killSwitch, (state) => {
    hub.broadcast({ type: "kill-switch", state });
  });
  const policyNews = new PolicyNews({
    policies,
    scheduleName: (id) => scheduler.list().find(({ grantId }) => grantId === id)?.scriptName,
    announce,
  });
  return {
    config,
    auth: new RunnerAuth(new Sessions({ dir })),
    db,
    keystore,
    vaults,
    wallets,
    scripts,
    chains,
    solana,
    jupiterKey: (env.JUPITER_API_KEY?.trim() ?? "") !== "",
    hub,
    runs,
    broker,
    pipeline,
    solanaPipeline,
    limits,
    actions,
    solanaActions,
    removals,
    metadata,
    emergency,
    notifier,
    policies,
    rules,
    ruleService,
    policyNews,
    grants,
    scheduler,
    vaultReset,
    close: () => {
      scheduler.stop();
      policyNews.stop();
      policies.stop();
      runs.killSwitch.trip("The runner is shutting down.");
      vaults.lock();
      db.$client.close();
    },
  };
}
