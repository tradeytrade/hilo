import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findSurfpool, surfpoolArgs, surfpoolEnv } from "./surfpool-process";

describe("findSurfpool", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("prefers SURFPOOL_PATH when it exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "hilo-surfpool-"));
    dirs.push(dir);
    const binary = join(dir, "custom-surfpool");
    writeFileSync(binary, "");
    expect(findSurfpool({ SURFPOOL_PATH: binary, PATH: "" })).toBe(binary);
  });

  it("finds it on PATH", () => {
    const dir = mkdtempSync(join(tmpdir(), "hilo-surfpool-"));
    dirs.push(dir);
    const binary = join(dir, process.platform === "win32" ? "surfpool.exe" : "surfpool");
    writeFileSync(binary, "");
    expect(findSurfpool({ PATH: dir, SURFPOOL_PATH: join(dir, "missing") })).toBe(binary);
  });
});

describe("surfpoolArgs", () => {
  it("starts an offline chain without a fork URL", () => {
    const args = surfpoolArgs({ port: 8899, wsPort: 8900 });
    expect(args).toContain("--offline");
    expect(args).not.toContain("--rpc-url");
    expect(args.slice(0, 7)).toEqual([
      "start",
      "--host",
      "127.0.0.1",
      "--port",
      "8899",
      "--ws-port",
      "8900",
    ]);
  });

  it("forks from the given RPC", () => {
    const args = surfpoolArgs({ port: 1, wsPort: 2, forkUrl: "https://rpc.example" });
    expect(args).not.toContain("--offline");
    expect(args[args.indexOf("--rpc-url") + 1]).toBe("https://rpc.example");
  });
});

describe("surfpoolEnv", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  const fresh = (): string => {
    const dir = mkdtempSync(join(tmpdir(), "hilo-surfpool-env-"));
    dirs.push(dir);
    return dir;
  };
  const withOpenSsl = (dir: string): string => {
    writeFileSync(join(dir, "libssl-3-x64.dll"), "");
    writeFileSync(join(dir, "libcrypto-3-x64.dll"), "");
    return dir;
  };

  it("leaves the environment alone outside Windows", () => {
    const env = { PATH: "/usr/bin" };
    expect(surfpoolEnv("/x/surfpool", env, "linux")).toBe(env);
  });

  it("leaves it alone when OpenSSL sits next to the binary", () => {
    const dir = withOpenSsl(fresh());
    const env = { Path: "" };
    expect(surfpoolEnv(join(dir, "surfpool.exe"), env, "win32")).toBe(env);
  });

  it("adds Git for Windows' mingw64/bin to PATH", () => {
    const git = fresh();
    mkdirSync(join(git, "cmd"));
    writeFileSync(join(git, "cmd", "git.exe"), "");
    mkdirSync(join(git, "mingw64", "bin"), { recursive: true });
    withOpenSsl(join(git, "mingw64", "bin"));
    const env = surfpoolEnv(join(fresh(), "surfpool.exe"), { Path: join(git, "cmd") }, "win32");
    expect(env.Path?.split(delimiter)).toContain(join(git, "cmd", "..", "mingw64", "bin"));
    expect(env.PATH).toBeUndefined();
  });

  it("explains what is missing when OpenSSL is nowhere", () => {
    expect(() =>
      surfpoolEnv(join(fresh(), "surfpool.exe"), { Path: "", ProgramFiles: fresh() }, "win32"),
    ).toThrow(/needs OpenSSL 3 on Windows/);
  });
});
