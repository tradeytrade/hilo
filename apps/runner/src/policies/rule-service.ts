import type { ChainClients, SolanaClients } from "@hilo/chain";
import type { KillSwitch } from "@hilo/engine";
import {
  SolanaAddressSchema,
  findChain,
  nativeToken,
  vaultOfChain,
  type VaultKind,
} from "@hilo/graph";
import { randomUUID } from "node:crypto";
import { getAddress, isAddress, parseUnits } from "viem";
import type { ScriptStore } from "../db/script-store";
import { RequestError } from "../http/errors";
import { behaviorHash } from "../schedules/graph-hash";
import type { WalletService } from "../wallets/wallet-service";
import type { Policies } from "./policies";
import {
  maxHours,
  notNarrow,
  type Rule,
  type RuleInput,
  type RuleScript,
  type TokenCap,
} from "./rule";
import { EVERYTHING, type RulePolicy, type Rules } from "./rules";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface CapView extends Omit<TokenCap, "perTx" | "perDay" | "total"> {
  readonly perTx: string | undefined;
  readonly perDay: string | undefined;
  readonly total: string | undefined;
  readonly spentToday: string;
  readonly spentTotal: string;
}

/** A rule as the editor shows it. Amounts are base units, as decimal strings. */
export interface RuleView extends Omit<Rule, "caps" | "capMicroUsd"> {
  readonly id: string;
  readonly state: RulePolicy["state"];
  readonly reason: string | undefined;
  readonly startedAt: number;
  readonly expiresAt: number;
  /** The longest it may last when it is renewed. */
  readonly maxHours: number;
  readonly caps: readonly CapView[];
  /** Names of the pinned scripts that are not the pinned version any more. */
  readonly changedScripts: readonly string[];
  /** How many transactions it signed in the last 24 hours. */
  readonly signedToday: number;
  /** The preset's cap in dollars and what counts toward it, in millionths. */
  readonly capMicroUsd: string | undefined;
  readonly microUsdToday: string;
}

export interface EverythingInput {
  readonly vault: VaultKind;
  readonly overrideLimits: boolean;
  /** "100" or "99.50". On mainnet only: test coins are worth nothing. Undefined is no cap. */
  readonly capUsd?: string | undefined;
  readonly hours: number;
}

function parseDollars(vault: VaultKind, text: string): bigint {
  if (vault !== "mainnet") {
    throw new RequestError(400, "A cap in dollars is for mainnet: test coins are worth nothing.");
  }
  const cap = /^\d{1,12}(\.\d{1,2})?$/.test(text) ? parseUnits(text, 6) : 0n;
  if (cap === 0n) {
    throw new RequestError(400, "Write the cap in dollars, like 100 or 99.50.");
  }
  return cap;
}

/** Makes and changes the owner's rules. Whatever lets one sign takes the vault's password. */
export class RuleService {
  constructor(
    private readonly o: {
      readonly policies: Policies;
      readonly rules: Rules;
      readonly wallets: WalletService;
      readonly scripts: ScriptStore;
      readonly chains: ChainClients;
      readonly solana: SolanaClients;
      readonly killSwitch: KillSwitch;
      readonly now?: () => number;
    },
  ) {}

  #now(): number {
    return (this.o.now ?? Date.now)();
  }

  list(): RuleView[] {
    return this.o.rules.list().map((policy) => this.#view(policy));
  }

  create(input: RuleInput, password: string): Promise<RuleView> {
    return this.#save(randomUUID(), input, password);
  }

  /** Saving a rule starts it again: a new expiry, and its total from zero. */
  update(id: string, input: RuleInput, password: string): Promise<RuleView> {
    if (this.#find(id).definition.vault !== input.vault) {
      throw new RequestError(400, "A rule cannot move to the other vault. Make a new one.");
    }
    return this.#save(id, input, password);
  }

  async #save(id: string, input: RuleInput, password: string): Promise<RuleView> {
    // From before its tokens are read: a pause or a deletion meanwhile wins.
    const interrupted = this.o.policies.watch(input.vault, id);
    return this.#start(id, await this.#rule(input), input.hours, password, interrupted);
  }

  /** The same rule for longer, with its total from zero. What it spent in 24 hours still counts. */
  renew(id: string, hours: number, password: string): Promise<RuleView> {
    return this.#start(id, this.#find(id).definition, hours, password);
  }

  /** The preset "Auto-approve everything" of one vault (ADR-0028 §C2). */
  everything(
    { vault, overrideLimits, capUsd, hours }: EverythingInput,
    password: string,
  ): Promise<RuleView> {
    const cap = capUsd === undefined ? undefined : parseDollars(vault, capUsd);
    const rule: Rule = {
      name: "Auto-approve everything",
      vault,
      everything: true,
      networks: "all",
      wallets: "any",
      actions: "any",
      anyToken: true,
      caps: [],
      recipients: { any: true, ownWallets: true, addresses: [] },
      scripts: "any",
      overrideLimits,
      ...(cap === undefined ? {} : { capMicroUsd: cap }),
    };
    return this.#start(EVERYTHING[vault], rule, hours, password);
  }

  async #start(
    id: string,
    rule: Rule,
    hours: number,
    password: string,
    interrupted?: () => boolean,
  ): Promise<RuleView> {
    this.#refuseWhileKilled();
    const most = maxHours(rule);
    if (!(hours > 0 && hours <= most)) {
      const missing = notNarrow(rule);
      throw new RequestError(
        400,
        missing === undefined
          ? `This rule can last at most ${String(most / 24)} days.`
          : `This rule can last at most ${String(most / 24)} days. For up to 30, choose ${missing}.`,
      );
    }
    const startedAt = this.#now();
    const expiresAt = startedAt + hours * HOUR_MS;
    try {
      await this.o.policies.activate(
        { id, kind: "rule", vault: rule.vault, definition: rule, startedAt, expiresAt },
        password,
        interrupted,
      );
    } catch (error) {
      // Perhaps it was pressed while the password was being checked: say so.
      this.#refuseWhileKilled();
      throw error;
    }
    return this.#view(this.#find(id));
  }

  #refuseWhileKilled(): void {
    if (this.o.killSwitch.tripped) {
      throw new RequestError(409, "The kill switch is on. Reset it before turning on a rule.");
    }
  }

  pause(id: string): RuleView {
    this.o.policies.pause(this.#find(id).id, "Paused in the editor.");
    return this.#view(this.#find(id));
  }

  /** What the preset signed keeps counting toward its 24 hours, should it be turned on again. */
  remove(id: string): void {
    const { definition } = this.#find(id);
    this.o.policies.end(id, "The rule was deleted.", { keepSpent: definition.everything === true });
  }

  #find(id: string): RulePolicy {
    const policy = this.o.rules.list().find((each) => each.id === id);
    if (policy === undefined) {
      throw new RequestError(404, "There is no such rule.");
    }
    return policy;
  }

  async #rule(input: RuleInput): Promise<Rule> {
    const { name, vault, networks, wallets, actions, anyToken, recipients, overrideLimits } = input;
    const empty = [
      [name, "Give the rule a name."],
      [networks, "Choose a network."],
      [wallets, "Choose a wallet."],
      [actions, "Choose what the rule may do."],
      [input.scripts, "Choose a script."],
    ] as const;
    for (const [value, message] of empty) {
      if (value.length === 0) {
        throw new RequestError(400, message);
      }
    }
    if (networks !== "all" && networks.some((key) => vaultOfChain(key) !== vault)) {
      throw new RequestError(400, "A rule is for test networks or for mainnets, not both.");
    }
    const known = new Set(this.o.wallets.inVault(vault).map(({ id }) => id));
    if (wallets !== "any" && !wallets.every((id) => known.has(id))) {
      throw new RequestError(400, "Choose wallets of this vault.");
    }
    const caps = await Promise.all(input.caps.map((cap) => this.#cap(cap)));
    for (const { chain, token } of caps) {
      if (vaultOfChain(chain) !== vault || (networks !== "all" && !networks.includes(chain))) {
        throw new RequestError(
          400,
          "A token's amounts are for a network the rule does not include.",
        );
      }
      if (caps.filter((other) => other.chain === chain && other.token === token).length > 1) {
        throw new RequestError(400, "A token appears twice. Keep one of them.");
      }
      if (!anyToken && !caps.some((other) => other.chain === chain && other.token === "native")) {
        throw new RequestError(
          400,
          `Add ${nativeToken(chain).symbol} on ${findChain(chain)?.name ?? chain} too: it pays the network fees.`,
        );
      }
    }
    if (!anyToken && caps.length === 0) {
      throw new RequestError(400, "Choose the tokens it may use, or allow any token.");
    }
    return {
      name,
      vault,
      networks,
      wallets,
      actions,
      anyToken,
      caps,
      recipients: {
        ...recipients,
        addresses: recipients.addresses.map((address) =>
          isAddress(address) ? getAddress(address) : address,
        ),
      },
      scripts: input.scripts === "any" ? "any" : input.scripts.map((each) => this.#script(each)),
      overrideLimits,
    };
  }

  #script({ id, pinned }: { readonly id: string; readonly pinned: boolean }): RuleScript {
    const graph = this.o.scripts.get(id);
    if (graph === undefined) {
      throw new RequestError(400, "Save the script to the runner first, then choose it.");
    }
    return { id, name: graph.name, ...(pinned ? { hash: behaviorHash(graph) } : {}) };
  }

  #changed({ scripts }: Rule): string[] {
    return scripts === "any"
      ? []
      : scripts.flatMap(({ id, hash }) => {
          const graph = hash === undefined ? undefined : this.o.scripts.get(id);
          return graph === undefined || behaviorHash(graph) === hash ? [] : [graph.name];
        });
  }

  /** The token's name and decimals come from the chain, never from the editor (M5 review R1). */
  async #cap({ chain, token, buyOnly, ...amounts }: RuleInput["caps"][number]): Promise<TokenCap> {
    const info = await this.#token(chain, token);
    if (buyOnly === true) {
      if (token === "native") {
        throw new RequestError(
          400,
          `${info.symbol} pays the network fees, so it cannot be only bought.`,
        );
      }
      return { chain, ...info, buyOnly };
    }
    const read = (text: string | undefined): bigint | undefined => {
      if (text === undefined || text === "") {
        return undefined;
      }
      // More decimals than the token has would be rounded, perhaps up.
      const [, decimals = ""] = /^\d+(?:\.(\d+))?$/.exec(text) ?? [undefined, "x".repeat(99)];
      if (decimals.length > info.decimals) {
        throw new RequestError(
          400,
          `${info.symbol}: write amounts as plain numbers, like 0.5, with at most ${String(info.decimals)} decimals.`,
        );
      }
      return parseUnits(text, info.decimals);
    };
    const [perTx, perDay, total] = [amounts.perTx, amounts.perDay, amounts.total].map(read);
    const given = [perTx, perDay, total].filter((amount) => amount !== undefined);
    if (given.some((amount, at) => amount <= 0n || amount < (given[at - 1] ?? 0n))) {
      throw new RequestError(
        400,
        `${info.symbol}: write amounts above zero, with 24 hours at least one transaction, and the total at least 24 hours.`,
      );
    }
    return {
      chain,
      ...info,
      ...(perTx === undefined ? {} : { perTx }),
      ...(perDay === undefined ? {} : { perDay }),
      ...(total === undefined ? {} : { total }),
    };
  }

  async #token(
    key: string,
    token: string,
  ): Promise<Pick<TokenCap, "token" | "symbol" | "decimals">> {
    const chain = findChain(key);
    if (token === "native") {
      const { symbol, decimals } = nativeToken(key);
      return { token, symbol, decimals };
    }
    if (chain?.family === "solana") {
      const mint = SolanaAddressSchema.safeParse(token);
      if (mint.success) {
        const { symbol, decimals } = (await this.o.solana.describeToken(chain.key, mint.data))
          .token;
        return { token, symbol, decimals };
      }
    } else if (chain !== undefined && isAddress(token)) {
      const { symbol, decimals } = await this.o.chains.tokenInfo(chain.key, getAddress(token));
      return { token: token.toLowerCase(), symbol, decimals };
    }
    throw new RequestError(400, `${token} is not a token of ${chain?.name ?? key}.`);
  }

  #view({ id, definition, state, reason, startedAt, expiresAt }: RulePolicy): RuleView {
    const { policies } = this.o;
    const day = this.#now() - DAY_MS;
    return {
      ...definition,
      id,
      state,
      reason,
      startedAt,
      expiresAt,
      maxHours: maxHours(definition),
      changedScripts: this.#changed(definition),
      signedToday: policies.signed(id, day),
      capMicroUsd: definition.capMicroUsd?.toString(),
      microUsdToday: policies.spentUsd(id, day).toString(),
      caps: definition.caps.map((cap) => ({
        ...cap,
        perTx: cap.perTx?.toString(),
        perDay: cap.perDay?.toString(),
        total: cap.total?.toString(),
        spentToday: policies.spent(id, cap.chain, cap.token, day).toString(),
        spentTotal: policies.spent(id, cap.chain, cap.token, startedAt).toString(),
      })),
    };
  }
}
