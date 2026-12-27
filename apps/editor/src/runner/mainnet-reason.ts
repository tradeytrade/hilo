import { useUi } from "../ui-store";
import { useRunner } from "./runner-store";

/** Why real money is within reach now, or undefined when it is not. */
export function useMainnetReason(): string | undefined {
  const mode = useUi((state) => state.mode === "mainnet");
  const open = useRunner((state) => state.mainnetKeystore?.state === "unlocked");
  if (mode && open) {
    return "Mainnet mode, and the mainnet vault is unlocked";
  }
  return mode ? "Mainnet mode" : open ? "The mainnet vault is unlocked" : undefined;
}
