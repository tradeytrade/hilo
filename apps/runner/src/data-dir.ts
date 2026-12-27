import { chmodSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, posix, win32 } from "node:path";

/**
 * An environment folder variable, unless it is empty or relative (as the XDG spec says), judged by
 * the rules of the platform it is for.
 */
function absolute(value: string | undefined, platform: NodeJS.Platform): string | undefined {
  const { isAbsolute } = platform === "win32" ? win32 : posix;
  return value !== undefined && value !== "" && isAbsolute(value) ? value : undefined;
}

/**
 * The per-user folder for the database, the vault and the runner token. Never inside the repo.
 * On Windows it is the local (not roaming) app data, so the vault never follows a roaming profile.
 */
export function defaultDataDir(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir(),
): string {
  if (platform === "win32") {
    return join(absolute(env.LOCALAPPDATA, platform) ?? join(home, "AppData", "Local"), "Hilo");
  }
  if (platform === "darwin") {
    return join(home, "Library", "Application Support", "Hilo");
  }
  return join(absolute(env.XDG_DATA_HOME, platform) ?? join(home, ".local", "share"), "hilo");
}

/** Thrown when a file or folder Hilo keeps secrets in is not this user's alone. */
export class UnsafeLocationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeLocationError";
  }
}

/**
 * On POSIX: refuses a path another user owns, and reports whether others may access it. Windows
 * protects the user's profile folders with ACLs instead, so there it trusts the location.
 */
export function privateToUser(path: string, platform: NodeJS.Platform = process.platform): boolean {
  if (platform === "win32" || process.getuid === undefined) {
    return true;
  }
  const stats = statSync(path);
  if (stats.uid !== process.getuid()) {
    throw new UnsafeLocationError(
      `${path} belongs to another user. Hilo will not use it. Set HILO_DATA_DIR to a folder of yours.`,
    );
  }
  return (stats.mode & 0o077) === 0;
}

/** Creates the folder, this user's only: refuses another user's folder and closes an open one. */
export function ensureDataDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!privateToUser(dir)) {
    chmodSync(dir, 0o700);
  }
  return dir;
}
