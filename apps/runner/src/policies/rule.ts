import { AnyAddressSchema, VAULT_KINDS, findChain, type VaultKind } from "@hilo/graph";
import { z } from "zod";

/** What a rule can allow. `create-token` covers everything a token's launch signs. */
export const RULE_ACTIONS = [
  "transfer",
  "swap",
  "approve",
  "batch-sell",
  "create-token",
  "bundle",
  "close-accounts",
] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];

/** A token a rule allows, and the most it may move of it, in base units. Each cap can be left out. */
export interface TokenCap {
  readonly chain: string;
  /** `native`, or a token address (lowercase on EVM) or mint. */
  readonly token: string;
  readonly symbol: string;
  readonly decimals: number;
  readonly perTx?: bigint;
  /** In any 24 hours. */
  readonly perDay?: bigint;
  /** Since the rule was made or renewed. */
  readonly total?: bigint;
  /** It may be bought, and never leaves the wallet under this rule: it needs no amounts. */
  readonly buyOnly?: true;
}

export interface RuleScript {
  readonly id: string;
  readonly name: string;
  /** Set: only this version of it (`behaviorHash`). */
  readonly hash?: string;
}

/** What the runner may sign without asking (ADR-0028 §C1). Every field has to match. */
export interface Rule {
  readonly name: string;
  /** Never both test networks and mainnets in one rule: they are different vaults. */
  readonly vault: VaultKind;
  /** The preset "Auto-approve everything" (§C2). */
  readonly everything?: true;
  readonly networks: "all" | readonly string[];
  readonly wallets: "any" | readonly string[];
  readonly actions: "any" | readonly RuleAction[];
  /** Tokens without a cap of their own match too, spent or bought. */
  readonly anyToken: boolean;
  readonly caps: readonly TokenCap[];
  /** Who may receive transfers, and spend approvals besides the network's exchange. */
  readonly recipients: {
    readonly any: boolean;
    readonly ownWallets: boolean;
    readonly addresses: readonly string[];
  };
  readonly scripts: "any" | readonly RuleScript[];
  /** Its own caps apply instead of the spending limits. */
  readonly overrideLimits: boolean;
  /**
   * The preset on mainnet: the most that everything it signs in any 24 hours may be worth, in
   * millionths of a dollar, over all wallets and networks (§C2).
   */
  readonly capMicroUsd?: bigint;
}

const Amount = z.string().trim().max(80).optional();
const Chain = z.string().refine((key) => findChain(key) !== undefined);

/**
 * A rule as the editor sends it: only its shape. What the user could get wrong is checked by
 * `RuleService`, whose messages reach them (a failed parse only names the field).
 */
export const RuleInput = z.object({
  name: z.string().trim().max(60),
  vault: z.enum(VAULT_KINDS),
  networks: z.union([z.literal("all"), z.array(Chain).max(30)]),
  wallets: z.union([z.literal("any"), z.array(z.string()).max(500)]),
  actions: z.union([z.literal("any"), z.array(z.enum(RULE_ACTIONS))]),
  anyToken: z.boolean(),
  caps: z
    .array(
      z.object({
        chain: Chain,
        token: z.union([z.literal("native"), AnyAddressSchema]),
        perTx: Amount,
        perDay: Amount,
        total: Amount,
        buyOnly: z.boolean().optional(),
      }),
    )
    .max(100),
  recipients: z.object({
    any: z.boolean(),
    ownWallets: z.boolean(),
    addresses: z.array(AnyAddressSchema).max(100),
  }),
  scripts: z.union([
    z.literal("any"),
    z.array(z.object({ id: z.string(), pinned: z.boolean() })).max(100),
  ]),
  overrideLimits: z.boolean(),
  hours: z.number().positive(),
});
export type RuleInput = z.infer<typeof RuleInput>;

export const MAX_RULE_HOURS = 7 * 24;
export const MAX_NARROW_HOURS = 30 * 24;

/**
 * What keeps a rule from being narrow, or undefined. The most a narrow one can ever move is known
 * when it is made, so it may last longer (§C1).
 */
export function notNarrow(rule: Rule): string | undefined {
  if (rule.networks === "all" || rule.networks.length > 1) {
    return "one network";
  }
  if (rule.wallets === "any" || rule.wallets.length > 1) {
    return "one wallet";
  }
  if (rule.actions === "any") {
    return "the actions it may do";
  }
  if (rule.anyToken) {
    return "the tokens it may use";
  }
  return rule.caps.some(
    ({ perTx, perDay, total, buyOnly }) =>
      buyOnly !== true && (perTx === undefined || perDay === undefined || total === undefined),
  )
    ? "a limit per transaction, per 24 hours and in total for each token"
    : undefined;
}

export function maxHours(rule: Rule): number {
  return notNarrow(rule) === undefined ? MAX_NARROW_HOURS : MAX_RULE_HOURS;
}

/** How many fields say "any": of several rules that match, the one with the fewest signs. */
export function breadth(rule: Rule): number {
  return [
    rule.everything === true,
    rule.networks === "all",
    rule.wallets === "any",
    rule.actions === "any",
    rule.anyToken,
    rule.recipients.any,
    rule.scripts === "any",
  ].filter(Boolean).length;
}
