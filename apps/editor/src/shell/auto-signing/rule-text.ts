import { KNOWN_CHAINS, findChain, formatUnits, vaultOfChain, type VaultKind } from "@hilo/graph";
import { shortAmount } from "../../document/short-amount";
import type { CapView, RuleAction, RuleInput, RuleView } from "../../runner/auto-signing-store";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

export const ACTION_TEXT: Record<RuleAction, string> = {
  transfer: "Transfers",
  swap: "Swaps",
  approve: "Token approvals (exact amounts)",
  "batch-sell": "Batch sells",
  "create-token": "Token creation",
  bundle: "Bundles",
  "close-accounts": "Closing token accounts",
};

export const VAULT_TEXT: Record<VaultKind, string> = {
  development: "Test networks",
  mainnet: "Mainnet",
};

export function chainsOf(vault: VaultKind): { readonly key: string; readonly name: string }[] {
  return KNOWN_CHAINS.filter(({ key }) => vaultOfChain(key) === vault);
}

/** "3 days", "5 h", "20 min": how long something still lasts. */
export function timeLeft(ms: number): string {
  if (ms >= 2 * DAY) {
    return `${String(Math.floor(ms / DAY))} days`;
  }
  return ms >= 2 * HOUR
    ? `${String(Math.floor(ms / HOUR))} h`
    : `${String(Math.max(1, Math.floor(ms / 60_000)))} min`;
}

export function hoursText(hours: number): string {
  const days = hours / 24;
  return hours <= 24 ? `${String(hours)} h` : `${String(days)} days`;
}

export function dollars(micro: string): string {
  return `$${(Number(BigInt(micro) / 10_000n) / 100).toFixed(2)}`;
}

export function amount(raw: string, { symbol, decimals }: CapView): string {
  return `${formatUnits(BigInt(raw), decimals)} ${symbol}`;
}

/** "0.01 of 0.05 ETH in 24 h · at most 0.01 ETH each": what a rule used of one token. */
export function capText(cap: CapView): string {
  if (cap.buyOnly === true) {
    return `${cap.symbol}: only bought`;
  }
  const used = (spent: string, most: string, when: string): string =>
    `${shortAmount(formatUnits(BigInt(spent), cap.decimals))} of ${amount(most, cap)} ${when}`;
  const parts = [
    cap.perTx === undefined ? undefined : `at most ${amount(cap.perTx, cap)} each`,
    cap.perDay === undefined ? undefined : used(cap.spentToday, cap.perDay, "in 24 h"),
    cap.total === undefined ? undefined : used(cap.spentTotal, cap.total, "in total"),
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? `${cap.symbol}: no limit` : parts.join(" · ");
}

function list(items: readonly string[]): string {
  return items.length < 2
    ? (items[0] ?? "nothing")
    : `${items.slice(0, -1).join(", ")} and ${items.at(-1) ?? ""}`;
}

type Described = Pick<
  RuleView,
  "vault" | "networks" | "wallets" | "actions" | "anyToken" | "recipients"
> & {
  readonly scripts: "any" | readonly { readonly name: string }[];
};

/** What a rule allows, in one sentence. */
export function sentence(rule: Described, walletName: (id: string) => string): string {
  const what =
    rule.actions === "any"
      ? "Anything a script does"
      : list(rule.actions.map((action, at) => (at === 0 ? ACTION_TEXT[action] : lower(action))));
  const where =
    rule.networks === "all"
      ? rule.vault === "mainnet"
        ? "every mainnet"
        : "every test network"
      : list(rule.networks.map((key) => findChain(key)?.name ?? key));
  const from = rule.wallets === "any" ? "any wallet" : list(rule.wallets.map(walletName));
  const { any, ownWallets, addresses } = rule.recipients;
  const others = addresses.length;
  const to = any
    ? "anyone"
    : list([
        ...(ownWallets ? ["your own wallets"] : []),
        ...(others === 0 ? [] : [`${String(others)} address${others === 1 ? "" : "es"}`]),
      ]);
  const scripts =
    rule.scripts === "any" ? "any script" : list(rule.scripts.map(({ name }) => `"${name}"`));
  const tokens = rule.anyToken ? ", with any token" : "";
  return `${what} on ${where}, from ${from} to ${to}, in ${scripts}${tokens}.`;
}

function lower(action: RuleAction): string {
  const text = ACTION_TEXT[action];
  return text.charAt(0).toLowerCase() + text.slice(1);
}

/**
 * What to choose for a rule to last up to 30 days instead of 7, or undefined if it may already
 * (ADR-0028 §C1). The runner decides; this only explains it while typing.
 */
export function neededFor30Days(rule: RuleInput): string | undefined {
  if (rule.networks === "all" || rule.networks.length !== 1) {
    return "one network";
  }
  if (rule.wallets === "any" || rule.wallets.length !== 1) {
    return "one wallet";
  }
  if (rule.actions === "any") {
    return "what it may do";
  }
  if (rule.anyToken) {
    return "its tokens";
  }
  return rule.caps.every(
    (cap) =>
      cap.buyOnly === true || [cap.perTx, cap.perDay, cap.total].every((text) => text !== ""),
  )
    ? undefined
    : "every amount of each token";
}
