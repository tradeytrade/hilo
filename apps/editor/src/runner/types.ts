import type { RunEvent } from "@hilo/engine";
import type { ChainFamily, Json, VaultKind } from "@hilo/graph";

export interface KeystoreStatus {
  readonly state: "none" | "locked" | "unlocked";
  readonly kind: VaultKind;
  readonly backupVerified: boolean;
  readonly backupCheck?: readonly number[];
  readonly autoLockMinutes: number;
}

export interface RunnerWallet {
  readonly id: string;
  /** The seed it comes from: it signs only for that vault's networks (ADR-0028). */
  readonly vault: VaultKind;
  readonly family: ChainFamily;
  readonly index: number;
  readonly address: string;
  readonly label: string;
}

/** A wallet removed from Hilo (ADR-0025): still derived from the seed, and restorable. */
export interface ArchivedWallet extends RunnerWallet {
  readonly archivedAt: number;
}

/** What one network said about a wallet, for the removal dialog. */
export interface NetworkCheckView {
  readonly chain: string;
  readonly name: string;
  readonly version: "testnet" | "mainnet";
  readonly state: "empty" | "holds" | "unchecked";
  readonly holdings: readonly string[];
  readonly problem?: string;
  readonly emptyAccounts?: {
    readonly count: number;
    readonly rent: string;
    readonly closable: boolean;
  };
}

/** What a development vault reset would remove and keep (the runner's `ResetPreview`). */
export interface ResetPreview {
  readonly vault: boolean;
  readonly wallets: readonly {
    readonly id: string;
    readonly label: string;
    readonly family: ChainFamily;
    readonly address: string;
    readonly archived: boolean;
  }[];
  readonly schedules: number;
  readonly runs: number;
  readonly transactions: number;
  readonly spends: number;
  readonly scriptsKept: number;
  readonly blockers: readonly string[];
}

/** What one wallet holds, network by network, before a reset (the runner's `ResetBalance`). */
export interface ResetBalance {
  readonly walletId: string;
  readonly check: { readonly networks: readonly NetworkCheckView[]; readonly empty: boolean };
}

/** Whether a wallet can be removed, and why not (the runner's `RemovalReview`). */
export interface RemovalView {
  readonly walletId: string;
  readonly blockers: readonly { readonly kind: string; readonly message: string }[];
  readonly check?: {
    readonly checkedAt: number;
    readonly networks: readonly NetworkCheckView[];
    readonly empty: boolean;
  };
  readonly removable: boolean;
  /** One sentence: why it stays, or that it holds nothing. */
  readonly reason: string;
  /** EVM: tokens Hilo never saw cannot be detected. */
  readonly note?: string;
}

export interface RunnerChain {
  readonly key: string;
  readonly name: string;
  readonly network: "fork" | "testnet" | "mainnet";
  readonly family: ChainFamily;
  /** An explorer link with `{address}` where the address goes. */
  readonly addressUrl: string | null;
  /** Where a testnet gives its coin away, if Hilo knows a place. */
  readonly faucetUrl: string | null;
  /** Mainnet: the setting in .env it still needs before it can be used, or null. */
  readonly needs?: string | null;
  /** Solana: who serves it. Never the URL, which may hold a key. */
  readonly endpoint?: EndpointView;
}

/** "public": Solana's own RPC, slow and limited; "provider": a URL of your own; "local": Surfpool. */
export type EndpointKind = "public" | "provider" | "local";

export interface EndpointView {
  readonly kind: EndpointKind;
  /** The setting in .env that changes it. */
  readonly envVar: string;
  /** The fork: where Surfpool reads mainnet's accounts from. */
  readonly upstream?: { readonly kind: EndpointKind; readonly envVar: string };
  /** Whether JUPITER_API_KEY is set. */
  readonly jupiterKey: boolean;
}

export interface Session {
  readonly version: string;
  readonly mainnetEnabled: boolean;
  readonly keystore: KeystoreStatus;
  /** Null while mainnet is off. */
  readonly mainnetKeystore: KeystoreStatus | null;
  /** This tab typed a network's name for a mainnet send before, so it is not asked again. */
  readonly mainnetConfirmed: boolean;
  /** Mainnet transactions are locked in the code of this version (ADR-0028, decision 8). */
  readonly mainnetSendingLocked: boolean;
  readonly killSwitch: KillSwitchView;
}

/** The runner's kill switch (R10). While on, nothing runs and nothing is signed. */
export interface KillSwitchView {
  readonly on: boolean;
  readonly reason: string | undefined;
  readonly at: number | undefined;
}

export interface Balance {
  readonly walletId: string;
  readonly balance: Json;
  /** Solana: the tokens it holds. */
  readonly tokens?: readonly Json[];
}

export type HubMessage =
  | { readonly type: "keystore"; readonly status: KeystoreStatus }
  | { readonly type: "run"; readonly event: RunEvent }
  | { readonly type: "confirm"; readonly request: ConfirmationView }
  | { readonly type: "confirm-closed"; readonly id: string; readonly outcome: string }
  | { readonly type: "tx"; readonly id: string }
  | {
      readonly type: "notice";
      readonly level: "info" | "warn";
      readonly message: string;
      /** The network it is about. */
      readonly chain?: string;
    }
  | { readonly type: "kill-switch"; readonly state: KillSwitchView }
  | { readonly type: "schedules" }
  /** A wallet was created or renamed, perhaps by a run. */
  | { readonly type: "wallets" }
  /** The development vault was reset: its wallets, schedules and run history are gone. */
  | { readonly type: "vault-reset" };

/** A transaction the runner is waiting for the user to approve (ADR-0019). */
export interface ConfirmationView {
  readonly id: string;
  readonly runId: string | undefined;
  readonly title: string;
  readonly lines: readonly (readonly [string, string])[];
  /** Echoed back on approval: the runner refuses an approval of anything else. */
  readonly digest: string;
  /** Why the vault password is needed too, or undefined for a plain confirmation. */
  readonly stepUp: string | undefined;
  /** The network it is for, by key. Undefined for a plain question. */
  readonly chain?: string | undefined;
  /** Mainnet: the word to type before the first send of this tab, e.g. "base". */
  readonly typeNetwork?: string | undefined;
  /** Mainnet: why "allow" must be typed too. */
  readonly typeAllow?: string | undefined;
  readonly createdAt: number;
}

export type TxState =
  | "signed"
  | "broadcast"
  | "confirmed"
  | "failed"
  | "replaced"
  | "cancelled"
  | "refused"
  /** Solana: cancelled, but it can still land until its blockhash expires. */
  | "stopping"
  /** Solana: never included before its blockhash expired. */
  | "expired";

/** A journaled transaction, as the history shows it. */
export interface TxView {
  readonly id: string;
  readonly runId: string | null;
  readonly purpose: string;
  readonly chain: string;
  readonly from: string;
  readonly to: string;
  /** Null on Solana, which has none. */
  readonly nonce: number | null;
  readonly hash: string;
  readonly state: TxState;
  readonly replaces: string | null;
  readonly title: string;
  readonly lines: readonly (readonly [string, string])[];
  readonly explorer: string | null;
  readonly createdAt: number;
}

export interface ApprovalView {
  readonly walletId: string;
  readonly owner: `0x${string}`;
  readonly token: `0x${string}`;
  readonly spender: `0x${string}`;
  readonly symbol: string;
  readonly decimals: number;
  /** Raw amount, as a decimal string. */
  readonly allowance: string;
}
