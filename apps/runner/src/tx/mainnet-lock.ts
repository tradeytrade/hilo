import { findChain } from "@hilo/graph";

/**
 * Whether Hilo may sign and send on mainnet at all (ADR-0028, decision 8). It is a constant on
 * purpose: no setting, flag or request can change it. The independent review of the mainnet and
 * auto-signing paths turns it on, in its own pull request, and nothing else may.
 */
const MAINNET_SENDING_REVIEWED = false as boolean;

export const MAINNET_LOCKED_MESSAGE =
  "Sending on mainnet is still locked in this version of Hilo, until its independent review is finished. Nothing was signed or sent.";

export function mainnetSendingLocked(): boolean {
  return !MAINNET_SENDING_REVIEWED;
}

/**
 * Refuses a signature or a broadcast for a mainnet, or for a chain Hilo does not know. The keystore
 * and the code that talks to the network both call it, each on its own.
 */
export function assertMaySendOn(idOrKey: number | string): void {
  const network = findChain(idOrKey)?.network;
  if (network === "fork" || network === "testnet") {
    return;
  }
  if (network === undefined) {
    throw new Error("Refusing to send: Hilo does not know this network. Nothing was sent.");
  }
  if (mainnetSendingLocked()) {
    throw new Error(MAINNET_LOCKED_MESSAGE);
  }
}
