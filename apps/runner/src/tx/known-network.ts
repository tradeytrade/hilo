import { findChain } from "@hilo/graph";

/**
 * Refuses a signature or a broadcast for a network Hilo does not know. The keystore and the code that
 * talks to the network both call it, each on its own, before anything else.
 */
export function assertKnownNetwork(idOrKey: number | string): void {
  if (findChain(idOrKey) === undefined) {
    throw new Error("Refusing to send: Hilo does not know this network. Nothing was sent.");
  }
}
