import type { RunEvent } from "@hilo/engine";
import type { MainnetView } from "../http/routes/mainnet";
import type { KeystoreStatus } from "../keystore/keystore";
import type { KillSwitchView } from "../safety/emergency-stop";
import type { ConfirmationMessage } from "../tx/confirmations";

export type HubMessage =
  | { readonly type: "keystore"; readonly status: KeystoreStatus }
  | { readonly type: "run"; readonly event: RunEvent }
  | ConfirmationMessage
  /** A transaction of the history changed state (the editor reloads it). */
  | { readonly type: "tx"; readonly id: string }
  /** The outcome of work started by a click (Speed up, Cancel, Revoke). */
  | {
      readonly type: "notice";
      readonly level: "info" | "warn";
      readonly message: string;
      /** The network it is about, if one: the console names it, and mainnet in red. */
      readonly chain?: string;
    }
  /** The kill switch was pressed or reset. */
  | { readonly type: "kill-switch"; readonly state: KillSwitchView }
  /** Mainnet was turned on or off. */
  | ({ readonly type: "mainnet" } & MainnetView)
  /** The schedules changed (the editor reloads them). */
  | { readonly type: "schedules" }
  /** A rule changed, or one signed something (the editor reloads them). */
  | { readonly type: "auto-signing" }
  /** A wallet was created or renamed, perhaps by a run. */
  | { readonly type: "wallets" }
  /** The development vault was reset: its wallets, schedules and run history are gone. */
  | { readonly type: "vault-reset" };

export interface HubClient {
  send: (data: string) => void;
}

/** Pushes events to every connected editor. */
export class EventHub {
  readonly #clients = new Set<HubClient>();

  add(client: HubClient): () => void {
    this.#clients.add(client);
    return () => {
      this.#clients.delete(client);
    };
  }

  get size(): number {
    return this.#clients.size;
  }

  broadcast(message: HubMessage): void {
    const data = JSON.stringify(message, (_key, value: unknown) =>
      typeof value === "bigint" ? value.toString() : value,
    );
    for (const client of this.#clients) {
      try {
        client.send(data);
      } catch {
        this.#clients.delete(client);
      }
    }
  }
}
