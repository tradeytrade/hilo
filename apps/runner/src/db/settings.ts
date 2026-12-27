import { eq } from "drizzle-orm";
import type { VaultKind } from "@hilo/graph";
import type { BackupFlag } from "../keystore/keystore";
import type { HiloDatabase } from "./database";
import { settings } from "./schema";

export function getSetting(db: HiloDatabase, key: string): string | undefined {
  return db.select().from(settings).where(eq(settings.key, key)).get()?.value;
}

export function setSetting(db: HiloDatabase, key: string, value: string): void {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
}

export function deleteSetting(db: HiloDatabase, key: string): void {
  db.delete(settings).where(eq(settings.key, key)).run();
}

/** Where each vault keeps whether its backup was verified. */
export const BACKUP_KEYS: Readonly<Record<VaultKind, string>> = {
  development: "backupVerified",
  mainnet: "backupVerified:mainnet",
};

export function backupFlag(db: HiloDatabase, kind: VaultKind = "development"): BackupFlag {
  const key = BACKUP_KEYS[kind];
  return {
    get: () => getSetting(db, key) === "true",
    set: (verified) => {
      setSetting(db, key, String(verified));
    },
  };
}
