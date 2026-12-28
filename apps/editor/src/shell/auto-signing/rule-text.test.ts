import { describe, expect, it } from "vitest";
import type { CapView, RuleInput } from "../../runner/auto-signing-store";
import { capText, dollars, neededFor30Days, sentence, timeLeft } from "./rule-text";

const HOUR = 3_600_000;
const ETH: CapView = {
  chain: "base",
  token: "native",
  symbol: "ETH",
  decimals: 18,
  spentToday: "10000000000000000",
  spentTotal: "30000000000000000",
};
const NARROW: RuleInput = {
  name: "Pay",
  vault: "mainnet",
  networks: ["base"],
  wallets: ["w1"],
  actions: ["transfer", "swap"],
  anyToken: false,
  caps: [{ chain: "base", token: "native", perTx: "0.01", perDay: "0.05", total: "0.2" }],
  recipients: { any: false, ownWallets: true, addresses: ["0x1", "0x2"] },
  scripts: [{ id: "s", pinned: true }],
  overrideLimits: false,
  hours: 24,
};

describe("a rule in words", () => {
  it("a token that is only bought has no amounts, and does not shorten the rule", () => {
    expect(capText({ ...ETH, token: "0x1", symbol: "USDC", buyOnly: true })).toBe(
      "USDC: only bought",
    );
    const bought = { chain: "base", token: "0x1", perTx: "", perDay: "", total: "" };
    const caps = [...NARROW.caps, { ...bought, buyOnly: true }];
    expect(neededFor30Days({ ...NARROW, caps })).toBeUndefined();
    expect(neededFor30Days({ ...NARROW, caps: [...NARROW.caps, bought] })).toBeDefined();
  });

  it("says everything a rule allows in one sentence", () => {
    const named = { ...NARROW, scripts: [{ name: "Weekly DCA" }] };
    expect(sentence(named, () => "Main")).toBe(
      'Transfers and swaps on Base, from Main to your own wallets and 2 addresses, in "Weekly DCA".',
    );
    expect(
      sentence(
        {
          vault: "mainnet",
          networks: "all",
          wallets: "any",
          actions: "any",
          anyToken: true,
          recipients: { any: true, ownWallets: false, addresses: [] },
          scripts: "any",
        },
        () => "",
      ),
    ).toBe(
      "Anything a script does on every mainnet, from any wallet to anyone, in any script, with any token.",
    );
  });

  it("shows what is left of each cap, exactly", () => {
    expect(capText({ ...ETH, perTx: "10000000000000000", perDay: "50000000000000000" })).toBe(
      "at most 0.01 ETH each · 0.01 of 0.05 ETH in 24 h",
    );
    expect(capText({ ...ETH, total: "50000000000000000" })).toBe("0.03 of 0.05 ETH in total");
    expect(capText(ETH)).toBe("ETH: no limit");
    expect(dollars("12345678")).toBe("$12.34");
  });

  it("says how long is left", () => {
    expect(timeLeft(72 * HOUR)).toBe("3 days");
    expect(timeLeft(47 * HOUR)).toBe("47 h");
    expect(timeLeft(20 * 60_000)).toBe("20 min");
    expect(timeLeft(0)).toBe("1 min");
  });

  it("says what a rule needs to last up to 30 days", () => {
    expect(neededFor30Days(NARROW)).toBeUndefined();
    expect(neededFor30Days({ ...NARROW, networks: ["base", "arbitrum"] })).toBe("one network");
    expect(neededFor30Days({ ...NARROW, wallets: "any" })).toBe("one wallet");
    expect(neededFor30Days({ ...NARROW, actions: "any" })).toBe("what it may do");
    expect(neededFor30Days({ ...NARROW, anyToken: true })).toBe("its tokens");
    const [cap] = NARROW.caps;
    expect(neededFor30Days({ ...NARROW, caps: cap ? [{ ...cap, total: "" }] : [] })).toBe(
      "every amount of each token",
    );
  });
});
