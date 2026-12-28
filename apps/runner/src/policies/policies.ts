import { VAULT_KINDS, vaultOfChain, type VaultKind } from "@hilo/graph";
import { eq, inArray } from "drizzle-orm";
import type { HiloDatabase } from "../db/database";
import { policies, policySpends } from "../db/schema";
import type { GrantWallet } from "../keystore/keystore";
import type { Vaults } from "../keystore/vaults";
import type { GrantScope } from "../schedules/grants";
import type { Rule } from "./rule";

/** What may be signed without asking: a schedule's grant, or a rule of the owner's. */
export type Policy = PolicyBase &
  (
    | { readonly kind: "schedule"; readonly definition: GrantScope }
    | { readonly kind: "rule"; readonly definition: Rule }
  );

interface PolicyBase {
  readonly id: string;
  readonly vault: VaultKind;
  /** When it was made or last renewed: its total counts from here. */
  readonly startedAt: number;
  readonly expiresAt: number;
  readonly state: "active" | "paused" | "expired";
  /** Why it is paused. */
  readonly reason: string | undefined;
  /** How many warnings of its expiry were sent. */
  readonly warned: number;
}

export type NewPolicy = Policy extends infer P
  ? P extends Policy
    ? Omit<P, "state" | "reason" | "warned">
    : never
  : never;

/** What one transaction used of a policy. */
export interface Charge {
  readonly chain: string;
  /** `native`, or a token address (lowercase on EVM) or mint. */
  readonly token: string;
  readonly amount: bigint;
  /** The dollar value of its whole transaction, on one of its charges. */
  readonly microUsd?: bigint | undefined;
}

interface Entry extends Charge {
  readonly row: number;
  readonly at: number;
}

/** A policy that stopped signing. A paused one can go on with the password; an ended one cannot. */
export type PolicyStop = (policy: Policy, reason: string, how: "paused" | "ended") => void;

/** Something asked of a policy that cannot be done; the message says what to do instead. */
export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PolicyError";
  }
}

const INTERRUPTED =
  "It was paused or deleted while the password was being checked, so it stays off. Turn it on again if you still want it.";

/** Bigints as `{"$n": "123"}`, so a stored definition reads back as it was. */
function toJson(definition: Policy["definition"]): string {
  return JSON.stringify(definition, (_key, value: unknown) =>
    typeof value === "bigint" ? { $n: value.toString() } : value,
  );
}

function fromJson(text: string): unknown {
  return JSON.parse(text, (_key, value: unknown) =>
    typeof value === "object" && value !== null && "$n" in value ? BigInt(String(value.$n)) : value,
  );
}

/**
 * Everything that lets the runner sign without asking (ADR-0028 §C). What a policy allows and what
 * it spent are stored; its keys are only ever in the keystore's memory. So a restart, a lock by hand
 * and the kill switch pause it, and resuming it with the password keeps its expiry and what it
 * spent. What a policy covers is decided by `Grants` and `Rules`, never here.
 */
export class Policies {
  readonly #all = new Map<string, Policy>();
  readonly #spent = new Map<string, Entry[]>();
  readonly #restarted: string[] = [];
  readonly #listeners = new Set<PolicyStop>();
  /** Counts what stops something, by its ID or its whole vault: see `watch`. */
  readonly #stops = new Map<string, number>();
  #stopped = false;

  constructor(
    private readonly vaults: Vaults,
    private readonly db: HiloDatabase,
    /** The wallets a policy signs for, as they are now. */
    private readonly walletsOf: (policy: NewPolicy) => readonly GrantWallet[],
    /** Something about them changed, for the editors. */
    private readonly changed: () => void = () => undefined,
    private readonly now: () => number = () => Date.now(),
  ) {
    for (const row of db.select().from(policies).all()) {
      const restarted = row.state === "active";
      const policy = {
        ...row,
        definition: fromJson(row.definition),
        state: restarted ? "paused" : row.state,
        reason: restarted ? "The runner restarted." : (row.reason ?? undefined),
      } as Policy;
      this.#all.set(row.id, policy);
      if (restarted) {
        this.#restarted.push(row.id);
        this.#store(policy);
      }
    }
    for (const { id: row, policyId, chain, token, amount, microUsd, at } of db
      .select()
      .from(policySpends)
      .all()) {
      this.#entries(policyId).push({
        row,
        chain,
        token,
        amount: BigInt(amount),
        microUsd: microUsd === null ? undefined : BigInt(microUsd),
        at,
      });
    }
  }

  /** For shutdown: from then on nothing is recorded, and the next start says it restarted. */
  stop(): void {
    this.#stopped = true;
  }

  /**
   * For whatever starts something and has to wait first, for a password check or the network: tells
   * whether it was paused or deleted since this call. A stop always wins over a start under way.
   */
  watch(vault: VaultKind, id: string): () => boolean {
    const count = (): number => (this.#stops.get(id) ?? 0) + (this.#stops.get(vault) ?? 0);
    const before = count();
    return () => count() !== before;
  }

  /** Stops whatever is starting under this ID (or in this vault). */
  interrupt(id: string): void {
    this.#stops.set(id, (this.#stops.get(id) ?? 0) + 1);
  }

  /**
   * Checks the vault's password, holds the keys and starts it. One with the same ID is replaced.
   * `interrupted` comes from `watch`, if the request began earlier than this call.
   */
  async activate(
    policy: NewPolicy,
    password: string,
    interrupted = this.watch(policy.vault, policy.id),
  ): Promise<Policy> {
    if (interrupted()) {
      // Before its keys are touched: it may have been resumed since, and then it keeps them.
      throw new PolicyError(INTERRUPTED);
    }
    const keystore = this.vaults.of(policy.vault);
    await keystore.holdForGrants([{ id: policy.id, wallets: this.walletsOf(policy) }], password);
    if (interrupted()) {
      keystore.releaseGrant(policy.id);
      throw new PolicyError(INTERRUPTED);
    }
    const active: Policy = { ...policy, state: "active", reason: undefined, warned: 0 };
    const row = {
      kind: policy.kind,
      vault: policy.vault,
      state: active.state,
      reason: null,
      definition: toJson(policy.definition),
      startedAt: policy.startedAt,
      expiresAt: policy.expiresAt,
      warned: 0,
    };
    this.#all.set(policy.id, active);
    this.db
      .insert(policies)
      .values({ id: policy.id, ...row })
      .onConflictDoUpdate({ target: policies.id, set: row })
      .run();
    this.changed();
    return active;
  }

  /**
   * Lets paused policies of one vault sign again, all of them or none. They keep their expiry and
   * what they spent.
   */
  async resume(vault: VaultKind, ids: readonly string[], password: string): Promise<void> {
    const paused = (): Policy[] =>
      ids.map((id) => {
        const policy = this.peek(id);
        if (policy?.state !== "paused" || policy.vault !== vault) {
          throw new PolicyError("One of these is not paused any more. Look at the list again.");
        }
        return policy;
      });
    const watches = ids.map((id) => this.watch(vault, id));
    const keystore = this.vaults.of(vault);
    await keystore.holdForGrants(
      paused().map((policy) => ({ id: policy.id, wallets: this.walletsOf(policy) })),
      password,
    );
    // The password check is slow: one may have been stopped meanwhile, and then no key stays.
    let ready;
    try {
      ready = paused();
      if (watches.some((interrupted) => interrupted())) {
        throw new PolicyError(INTERRUPTED);
      }
    } catch (error) {
      for (const id of ids) {
        keystore.releaseGrant(id);
      }
      throw error;
    }
    for (const policy of ready) {
      this.#store({ ...policy, state: "active", reason: undefined });
    }
  }

  /** Those that were active until this start of the runner. */
  get restarted(): readonly string[] {
    return this.#restarted;
  }

  /** Remembers that this many warnings of its expiry were sent, so none is sent twice. */
  setWarned(id: string, warned: number): void {
    const policy = this.#all.get(id);
    if (policy !== undefined && !this.#stopped) {
      this.#store({ ...policy, warned });
    }
  }

  /** Called with each policy that stops signing, why, and whether it can be resumed. */
  onStop(listener: PolicyStop): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** One that may sign now, or undefined. */
  get(id: string): Policy | undefined {
    const policy = this.peek(id);
    return policy?.state === "active" ? policy : undefined;
  }

  /** The same, whatever its state. One past its expiry is ended here. */
  peek(id: string): Policy | undefined {
    const policy = this.#all.get(id);
    if (policy !== undefined && policy.state !== "expired" && this.now() >= policy.expiresAt) {
      this.#expire(policy);
      return this.#all.get(id);
    }
    return policy;
  }

  list(): Policy[] {
    return [...this.#all.keys()].flatMap((id) => this.peek(id) ?? []);
  }

  /** A grant goes with its expiry (its schedule stays); a rule stays listed until it is renewed. */
  #expire(policy: Policy): void {
    if (policy.kind === "schedule") {
      this.end(policy.id, "The grant expired.");
      return;
    }
    this.vaults.of(policy.vault).releaseGrant(policy.id);
    if (!this.#stopped) {
      this.#store({ ...policy, state: "expired", reason: undefined });
      this.#tell(policy, "It expired.", "ended");
    }
  }

  /** Wipes its keys. It keeps what it spent and its expiry, for `resume`. */
  pause(id: string, reason: string): void {
    this.interrupt(id);
    const policy = this.#all.get(id);
    if (policy === undefined) {
      return;
    }
    this.vaults.of(policy.vault).releaseGrant(id);
    if (policy.state === "active" && !this.#stopped) {
      this.#store({ ...policy, state: "paused", reason });
      this.#tell(policy, reason, "paused");
    }
  }

  /** Every active policy, or those of one vault. */
  pauseAll(reason: string, vault?: VaultKind): void {
    for (const kind of vault === undefined ? VAULT_KINDS : [vault]) {
      this.interrupt(kind);
    }
    for (const policy of [...this.#all.values()]) {
      if (vault === undefined || policy.vault === vault) {
        this.pause(policy.id, reason);
      }
    }
  }

  /** Forgets the policy and, unless told to keep it, what it spent. */
  end(id: string, reason: string, { keepSpent = false } = {}): void {
    this.interrupt(id);
    const policy = this.#all.get(id);
    if (policy === undefined) {
      return;
    }
    this.vaults.of(policy.vault).releaseGrant(id);
    if (this.#stopped) {
      return;
    }
    this.#all.delete(id);
    this.db.transaction((t) => {
      t.delete(policies).where(eq(policies.id, id)).run();
      if (!keepSpent) {
        t.delete(policySpends).where(eq(policySpends.policyId, id)).run();
        this.#spent.delete(id);
      }
    });
    this.#tell(policy, reason, "ended");
    this.changed();
  }

  endAll(reason: string, vault: VaultKind): void {
    this.interrupt(vault);
    for (const policy of [...this.#all.values()]) {
      if (policy.vault === vault) {
        this.end(policy.id, reason);
      }
    }
  }

  #entries(id: string): Entry[] {
    const entries = this.#spent.get(id) ?? [];
    this.#spent.set(id, entries);
    return entries;
  }

  /** What it signed away of a token since a moment. */
  spent(id: string, chain: string, token: string, since: number): bigint {
    return this.#entries(id)
      .filter((entry) => entry.chain === chain && entry.token === token && entry.at >= since)
      .reduce((sum, { amount }) => sum + amount, 0n);
  }

  /** The dollar value of what it signed since a moment, in millionths, on every network. */
  spentUsd(id: string, since: number): bigint {
    return this.#entries(id)
      .filter(({ at }) => at >= since)
      .reduce((sum, { microUsd = 0n }) => sum + microUsd, 0n);
  }

  /** How many transactions a rule signed since a moment: each has one native charge, for its fee. */
  signed(id: string, since: number): number {
    return this.#entries(id).filter(({ token, at }) => token === "native" && at >= since).length;
  }

  /** Whether it holds the key of this wallet: not that of one created after it was started. */
  holds(policy: Policy, address: string): boolean {
    return this.vaults.of(policy.vault).holdsGrant(policy.id, address);
  }

  /**
   * Counts charges, before the transaction is signed: a crash in between counts too much, never
   * too little. Returns how to take them back if nothing was signed after all.
   */
  charge(id: string, charges: readonly Charge[]): () => void {
    const at = this.now();
    const added = this.db.transaction((t) =>
      charges
        .filter(({ amount }) => amount > 0n)
        .map((charge): Entry => {
          const { lastInsertRowid } = t
            .insert(policySpends)
            .values({
              ...charge,
              policyId: id,
              amount: charge.amount.toString(),
              microUsd: charge.microUsd?.toString() ?? null,
              at,
            })
            .run();
          return { ...charge, row: Number(lastInsertRowid), at };
        }),
    );
    this.#entries(id).push(...added);
    this.changed();
    return () => {
      const rows = added.map(({ row }) => row);
      this.#spent.set(
        id,
        this.#entries(id).filter(({ row }) => !rows.includes(row)),
      );
      if (rows.length > 0) {
        this.db.delete(policySpends).where(inArray(policySpends.id, rows)).run();
        this.changed();
      }
    };
  }

  #tell(policy: Policy, reason: string, how: "paused" | "ended"): void {
    for (const listener of [...this.#listeners]) {
      listener(policy, reason, how);
    }
  }

  #store(policy: Policy): void {
    this.#all.set(policy.id, policy);
    this.db
      .update(policies)
      .set({ state: policy.state, reason: policy.reason ?? null, warned: policy.warned })
      .where(eq(policies.id, policy.id))
      .run();
    this.changed();
  }
}

/** The vault a network's policies belong to. */
export function policyVault(chain: string): VaultKind {
  return vaultOfChain(chain) ?? "development";
}
