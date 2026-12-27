import { MAINNET_OFF } from "@hilo/chain";
import type { ChainFamily, SolanaAddress, VaultKind } from "@hilo/graph";
import { and, asc, eq, inArray, isNotNull, isNull, max } from "drizzle-orm";
import type { Address } from "viem";
import { randomUUID } from "node:crypto";
import type { HiloDatabase } from "../db/database";
import { wallets } from "../db/schema";
import { RequestError } from "../http/errors";
import type { Vaults } from "../keystore/vaults";

interface WalletRowBase {
  readonly id: string;
  /** The seed it is derived from. A mainnet wallet signs on mainnet only, and no other does. */
  readonly vault: VaultKind;
  /** Counted per vault and family: EVM wallet 0 and Solana wallet 0 both exist. */
  readonly index: number;
  readonly label: string;
}
export interface EvmWalletRow extends WalletRowBase {
  readonly family: "evm";
  readonly address: Address;
}
export interface SolanaWalletRow extends WalletRowBase {
  readonly family: "solana";
  readonly address: SolanaAddress;
}
export type WalletRow = EvmWalletRow | SolanaWalletRow;

/** A wallet removed from Hilo (ADR-0025): still derived from the seed, and restorable. */
export type ArchivedWalletRow = WalletRow & { readonly archivedAt: number };

const MAX_LABEL = 40;

function cleanLabel(label: string): string {
  const trimmed = label.trim();
  if (trimmed === "" || trimmed.length > MAX_LABEL) {
    throw new RequestError(400, `A wallet label needs 1 to ${String(MAX_LABEL)} characters.`);
  }
  return trimmed;
}

/**
 * Wallets derived from the development seed and, while mainnet is on, from the mainnet seed. With
 * mainnet off its wallets are left out everywhere, as if they did not exist. The database holds
 * public data only.
 */
export class WalletService {
  constructor(
    private readonly db: HiloDatabase,
    private readonly vaults: Vaults,
    /** Told after a wallet was created or renamed, by a run or by a person, so editors show it. */
    private readonly onChange: () => void = () => undefined,
  ) {}

  /** The wallets in use. Removed ones are left out: see `archived`. */
  list(): WalletRow[] {
    return this.#rows(false).map(withoutArchive);
  }

  /** The wallets in use of one vault: the ones a network of that vault can use. */
  inVault(vault: VaultKind): WalletRow[] {
    return this.list().filter((wallet) => wallet.vault === vault);
  }

  /** Removed wallets, newest removal first. */
  archived(): ArchivedWalletRow[] {
    return this.#rows(true)
      .flatMap((row) => (row.archivedAt === null ? [] : [{ ...row, archivedAt: row.archivedAt }]))
      .sort((a, b) => b.archivedAt - a.archivedAt);
  }

  /**
   * Every wallet ever derived from a vault, removed ones too: what the keystore checks that vault
   * against. Answers for the mainnet vault even while mainnet is off.
   */
  everyWallet(vault: VaultKind): WalletRow[] {
    return [...this.#rows(false, [vault]), ...this.#rows(true, [vault])].map(withoutArchive);
  }

  #rows(
    archived: boolean,
    vaults: readonly VaultKind[] = this.vaults.kinds(),
  ): (WalletRow & { readonly archivedAt: number | null })[] {
    return this.db
      .select({
        id: wallets.id,
        vault: wallets.vault,
        family: wallets.family,
        index: wallets.index,
        address: wallets.address,
        label: wallets.label,
        archivedAt: wallets.archivedAt,
      })
      .from(wallets)
      .where(
        and(
          inArray(wallets.vault, [...vaults]),
          archived ? isNotNull(wallets.archivedAt) : isNull(wallets.archivedAt),
        ),
      )
      .orderBy(asc(wallets.vault), asc(wallets.family), asc(wallets.index))
      .all()
      .map((row) =>
        row.family === "solana"
          ? { ...row, family: "solana" as const, address: row.address as SolanaAddress }
          : { ...row, family: "evm" as const, address: row.address as Address },
      );
  }

  get(id: string): WalletRow {
    const found = this.list().find((wallet) => wallet.id === id);
    if (found !== undefined) {
      return found;
    }
    const removed = this.archived().find((wallet) => wallet.id === id);
    if (removed !== undefined) {
      throw new RequestError(
        409,
        `${removed.label} was removed from Hilo. Restore it under Wallets › Removed wallets to use it again.`,
      );
    }
    if (this.everyWallet("mainnet").some((wallet) => wallet.id === id)) {
      throw new RequestError(409, `This is a mainnet wallet. ${MAINNET_OFF}`);
    }
    throw new RequestError(404, "There is no such wallet. Refresh the wallet list.");
  }

  /** A removed wallet, by ID. */
  getArchived(id: string): ArchivedWalletRow {
    const found = this.archived().find((wallet) => wallet.id === id);
    if (found === undefined) {
      throw new RequestError(404, "That wallet is not among the removed ones. Refresh the list.");
    }
    return found;
  }

  /**
   * Removes a wallet from Hilo (ADR-0025). Its row stays, so its index is never used again and it
   * can be restored. The caller checks first that it is empty and unused (`WalletRemovals`).
   */
  archive(id: string): WalletRow {
    const wallet = this.get(id);
    this.db
      .update(wallets)
      .set({ archivedAt: Date.now() })
      .where(and(eq(wallets.id, id), isNull(wallets.archivedAt)))
      .run();
    this.onChange();
    return wallet;
  }

  /** Brings a removed wallet back, with its index and address. A label taken meanwhile gets a number. */
  restore(id: string): WalletRow {
    const wallet = this.getArchived(id);
    const label = this.#freeLabel(wallet.label, wallet.family);
    this.db.update(wallets).set({ archivedAt: null, label }).where(eq(wallets.id, id)).run();
    this.onChange();
    return { ...withoutArchive(wallet), label };
  }

  /** An EVM wallet, or a readable refusal: for the EVM-only paths (viem, Uniswap). */
  getEvm(id: string): EvmWalletRow {
    const wallet = this.get(id);
    if (wallet.family !== "evm") {
      throw new RequestError(400, `${wallet.label} is a Solana wallet; this needs an EVM wallet.`);
    }
    return wallet;
  }

  /** A Solana wallet, or a readable refusal: for the Solana-only paths. */
  getSolana(id: string): SolanaWalletRow {
    const wallet = this.get(id);
    if (wallet.family !== "solana") {
      throw new RequestError(400, `${wallet.label} is an EVM wallet; this needs a Solana wallet.`);
    }
    return wallet;
  }

  /**
   * Derives the next wallet of a family from a vault, which must be unlocked and have its backup
   * verified. Removed wallets keep their index, so it is never reused. A label already in use gets
   * a number: a script that creates a wallet on every run would otherwise leave several nobody can
   * tell apart.
   */
  create(label: string, family: ChainFamily = "evm", vault: VaultKind = "development"): WalletRow {
    const name = this.#freeLabel(cleanLabel(label), family);
    const hd = this.vaults.of(vault).wallets();
    const last = this.db
      .select({ value: max(wallets.index) })
      .from(wallets)
      .where(and(eq(wallets.vault, vault), eq(wallets.family, family)))
      .get()?.value;
    const index = last === null || last === undefined ? 0 : last + 1;
    const id = randomUUID();
    const row: WalletRow =
      family === "solana"
        ? { id, vault, family, index, address: hd.solana.address(index), label: name }
        : { id, vault, family, index, address: hd.address(index), label: name };
    this.db
      .insert(wallets)
      .values({ ...row, createdAt: Date.now() })
      .run();
    this.onChange();
    return row;
  }

  #freeLabel(label: string, family: ChainFamily): string {
    const used = new Set(
      this.list().flatMap((wallet) => (wallet.family === family ? [wallet.label] : [])),
    );
    let name = label;
    for (let n = 2; used.has(name); n += 1) {
      const suffix = ` ${String(n)}`;
      name = `${label.slice(0, MAX_LABEL - suffix.length)}${suffix}`;
    }
    return name;
  }

  rename(id: string, label: string): WalletRow {
    const wallet = this.get(id);
    const name = cleanLabel(label);
    this.db.update(wallets).set({ label: name }).where(eq(wallets.id, id)).run();
    this.onChange();
    return { ...wallet, label: name };
  }
}

function withoutArchive(row: WalletRow & { readonly archivedAt: number | null }): WalletRow {
  const { archivedAt: _archived, ...wallet } = row;
  return wallet;
}

/** The EVM wallets of a list, for the EVM-only paths. */
export function evmWallets(rows: readonly WalletRow[]): EvmWalletRow[] {
  return rows.filter((row): row is EvmWalletRow => row.family === "evm");
}

/** The Solana wallets of a list. */
export function solanaWallets(rows: readonly WalletRow[]): SolanaWalletRow[] {
  return rows.filter((row): row is SolanaWalletRow => row.family === "solana");
}
