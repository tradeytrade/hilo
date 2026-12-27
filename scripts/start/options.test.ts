import { describe, expect, it } from "vitest";
import { parseStartArgs } from "./options";

describe("parseStartArgs", () => {
  it("starts only the runner and the editor by default, and opens the browser", () => {
    expect(parseStartArgs([])).toEqual({ forks: [], solana: undefined, open: true });
  });

  it("reads which EVM networks to fork, Base by default", () => {
    expect(parseStartArgs(["--fork"]).forks).toEqual(["base"]);
    expect(parseStartArgs(["--fork", "--no-open"])).toMatchObject({ forks: ["base"], open: false });
    expect(parseStartArgs(["--fork", "plain"]).forks).toEqual(["plain"]);
    expect(parseStartArgs(["--fork", "arbitrum,bnb,arbitrum"]).forks).toEqual(["arbitrum", "bnb"]);
  });

  it("reads the Solana chain kind", () => {
    expect(parseStartArgs(["--solana"]).solana).toBe("fork");
    expect(parseStartArgs(["--solana", "plain"]).solana).toBe("plain");
    expect(parseStartArgs(["--solana", "--fork", "plain"])).toEqual({
      forks: ["plain"],
      solana: "fork",
      open: true,
    });
  });

  it("ignores pnpm's -- separator and honours --no-open", () => {
    expect(parseStartArgs(["--", "--no-open"]).open).toBe(false);
  });

  it("explains bad input", () => {
    expect(() => parseStartArgs(["--fork", "mainnet"])).toThrow(
      /no fork called "mainnet". Choose from base, arbitrum, optimism, polygon, bnb, or plain/,
    );
    expect(() => parseStartArgs(["--fork", "plain,bnb"])).toThrow(/runs alone/);
    expect(() => parseStartArgs(["--chain"])).toThrow(/Unknown option "--chain"/);
  });
});
