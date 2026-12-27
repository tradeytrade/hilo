import Database from "better-sqlite3";
import { drizzle, type BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { join } from "node:path";
import * as schema from "./schema";

export const DB_FILE = "hilo.db";

export type HiloDatabase = BetterSQLite3Database<typeof schema> & {
  readonly $client: Database.Database;
};

/** Opens (or creates) the database and brings its schema up to date. */
export function openDatabase(dir: string, migrationsFolder: string): HiloDatabase {
  const client = new Database(join(dir, DB_FILE));
  // WAL for concurrent reads; FULL sync so each journal write is on disk before it resolves.
  client.pragma("journal_mode = WAL");
  client.pragma("synchronous = FULL");
  client.pragma("foreign_keys = ON");
  const db = drizzle({ client, schema });
  migrate(db, { migrationsFolder });
  return db;
}
