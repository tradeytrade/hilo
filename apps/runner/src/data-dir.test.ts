import { chmodSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultDataDir, ensureDataDir } from "./data-dir";
import { SESSIONS_FILE, Sessions } from "./http/sessions";

describe("defaultDataDir", () => {
  it.each([
    [
      "win32",
      { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local", APPDATA: "C:\\Users\\me\\AppData\\Roaming" },
      join("C:\\Users\\me\\AppData\\Local", "Hilo"),
    ],
    ["win32", {}, join("/home/me", "AppData", "Local", "Hilo")],
    ["win32", { LOCALAPPDATA: "" }, join("/home/me", "AppData", "Local", "Hilo")],
    ["darwin", {}, join("/home/me", "Library", "Application Support", "Hilo")],
    ["linux", { XDG_DATA_HOME: "/data" }, join("/data", "hilo")],
    ["linux", {}, join("/home/me", ".local", "share", "hilo")],
    ["linux", { XDG_DATA_HOME: "" }, join("/home/me", ".local", "share", "hilo")],
    ["linux", { XDG_DATA_HOME: "relative" }, join("/home/me", ".local", "share", "hilo")],
  ] as const)("on %s with %j", (platform, env, expected) => {
    expect(defaultDataDir(env, platform, "/home/me")).toBe(expected);
  });
});

const posix = process.platform !== "win32";

describe("a private data folder and sessions file", () => {
  let dir: string;
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("keeps sessions across restarts", () => {
    dir = ensureDataDir(mkdtempSync(join(tmpdir(), "hilo-data-")));
    const first = new Sessions({ dir });
    const token = first.claim(first.startCode()) ?? "";
    expect(new Sessions({ dir }).verify(token)).toBeDefined();
  });

  it.skipIf(!posix)("closes a folder others can open", () => {
    dir = mkdtempSync(join(tmpdir(), "hilo-data-"));
    chmodSync(dir, 0o755);
    ensureDataDir(dir);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
  });

  it.skipIf(!posix)("ignores a sessions file others could change, since it may be planted", () => {
    dir = ensureDataDir(mkdtempSync(join(tmpdir(), "hilo-data-")));
    const first = new Sessions({ dir });
    const token = first.claim(first.startCode()) ?? "";
    const path = join(dir, SESSIONS_FILE);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    chmodSync(path, 0o666);
    expect(new Sessions({ dir }).verify(token)).toBeUndefined();
    expect(existsSync(path)).toBe(false);
  });
});
