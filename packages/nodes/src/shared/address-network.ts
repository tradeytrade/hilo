import { NETWORK_KEYS, type NetworkKey, type NetworkMove } from "@hilo/graph";
import { z } from "zod";
import { hint } from "./hints";

/**
 * The network a pasted address was left on when the script moved to another one: validation then
 * asks for the new address, and moving back makes the old one right again. Absent otherwise.
 */
export function addressNetworkField(
  setting: string,
): z.ZodOptional<z.ZodEnum<{ [K in NetworkKey]: K }>> {
  return z
    .enum(NETWORK_KEYS)
    .optional()
    .meta(hint({ describes: setting }));
}

/** Where an address that Hilo cannot translate belongs after a move: undefined once it is back. */
export function leftBehind(
  before: NetworkKey | undefined,
  { from, toNetwork }: NetworkMove,
): NetworkKey | undefined {
  const home = before ?? from;
  return home === toNetwork ? undefined : home;
}
