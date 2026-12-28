import type { GrantWallet } from "../keystore/keystore";
import type { WalletRow, WalletService } from "../wallets/wallet-service";
import type { NewPolicy } from "./policies";

function held({ family, index, address }: WalletRow): GrantWallet {
  return { family, index, address } as GrantWallet;
}

/**
 * The wallets a policy signs for. "Any wallet" means those of its vault that exist when its keys are
 * taken: a wallet created later is covered after the next resume (ADR-0028 §C4).
 */
export function walletsOfPolicy(
  policy: NewPolicy,
  wallets: Pick<WalletService, "inVault">,
): GrantWallet[] {
  if (policy.kind === "schedule") {
    const { family, walletIndex: index, address } = policy.definition;
    return [{ family, index, address } as GrantWallet];
  }
  const { wallets: chosen } = policy.definition;
  return wallets
    .inVault(policy.vault)
    .filter(({ id }) => chosen === "any" || chosen.includes(id))
    .map(held);
}
