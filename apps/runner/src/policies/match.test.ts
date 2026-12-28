import { describe, expect, it } from "vitest";
import type { TxFacts } from "./facts";
import { mismatch, type RuleLedger } from "./match";
import { RULE_ACTIONS, breadth, maxHours, notNarrow, type Rule, type TokenCap } from "./rule";

const HOUR = 3_600_000;
const NOW = 1_000 * HOUR;
const OWN = "0x1111111111111111111111111111111111111111";
const FRIEND = "0x70997970c51812dc3a010c7d01b50e0d17dc79c8";
const STRANGER = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const BASE = "anvil-base-fork";

const cap = (token: string, perTx?: bigint, perDay?: bigint, total?: bigint): TokenCap => ({
  chain: BASE,
  token,
  symbol: token === "native" ? "ETH" : "USDC",
  decimals: 0,
  ...(perTx === undefined ? {} : { perTx }),
  ...(perDay === undefined ? {} : { perDay }),
  ...(total === undefined ? {} : { total }),
});

const narrow: Rule = {
  name: "Pay a friend",
  vault: "development",
  networks: [BASE],
  wallets: ["w1"],
  actions: ["transfer"],
  anyToken: false,
  caps: [cap("native", 100n, 250n, 400n)],
  recipients: { any: false, ownWallets: false, addresses: [FRIEND] },
  scripts: [{ id: "scr", name: "Script", hash: "v1" }],
  overrideLimits: false,
};

const everything: Rule = {
  name: "Auto-approve everything",
  vault: "development",
  everything: true,
  networks: "all",
  wallets: "any",
  actions: "any",
  anyToken: true,
  caps: [],
  recipients: { any: true, ownWallets: true, addresses: [] },
  scripts: "any",
  overrideLimits: false,
};

const pay: TxFacts = {
  chain: BASE,
  walletId: "w1",
  walletAddress: OWN,
  actions: ["transfer"],
  undecoded: undefined,
  recipient: FRIEND,
  spends: [{ token: "native", amount: 100n }],
  forSwap: undefined,
  buys: undefined,
  costs: 1n,
  script: { id: "scr", hash: "v1" },
};

function ledger(spends: readonly { token: string; amount: bigint; at: number }[] = []): RuleLedger {
  return {
    spent: (_chain, token, since) =>
      spends
        .filter((each) => each.token === token && each.at >= since)
        .reduce((sum, { amount }) => sum + amount, 0n),
    spentUsd: () => 0n,
    startedAt: NOW - 100 * HOUR,
    now: NOW,
    isOwn: (address) => address === OWN,
  };
}

const reason = (rule: Rule, tx: TxFacts, used = ledger()): string | undefined =>
  mismatch(rule, tx, used)?.reason;

describe("whether a rule covers a transaction (ADR-0028 §C1)", () => {
  it("covers one that matches every field", () => {
    expect(reason(narrow, pay)).toBeUndefined();
    expect(reason(everything, pay)).toBeUndefined();
  });

  it.each<[string, Partial<TxFacts>, RegExp]>([
    ["a network of the other vault", { chain: "base" }, /another vault/],
    ["another network", { chain: "anvil-polygon-fork" }, /not for this network/],
    ["another wallet", { walletId: "w2" }, /not for this wallet/],
    ["another action", { actions: ["swap"] }, /does not allow this action/],
    ["an action beside the allowed one", { actions: ["bundle", "transfer"] }, /this action/],
    ["no known action", { actions: [] }, /cannot tell/],
    ["bytes that do not do what they say", { undecoded: "The amount differs." }, /differs/],
    ["another script", { script: { id: "other", hash: "v1" } }, /not for this script/],
    ["a changed script", { script: { id: "scr", hash: "v2" } }, /not for this version/],
    ["another recipient", { recipient: STRANGER }, /not an allowed recipient/],
    ["an own wallet it does not allow", { recipient: OWN }, /not an allowed recipient/],
    ["another token", { spends: [{ token: USDC, amount: 1n }] }, /this token/],
    [
      "a second token beside the allowed one",
      { spends: [...pay.spends, { token: USDC, amount: 1n }] },
      /this token/,
    ],
    ["an approval for a token it does not name", { forSwap: { token: USDC, amount: 1n } }, /token/],
    ["one unit too much", { spends: [{ token: "native", amount: 101n }] }, /100 ETH per trans/],
  ])("does not cover %s", (_name, change, message) => {
    expect(reason(narrow, { ...pay, ...change })).toMatch(message);
  });

  describe("what a swap buys", () => {
    const swap: TxFacts = { ...pay, actions: ["swap"], recipient: undefined, buys: USDC };
    const rule: Rule = { ...narrow, actions: ["swap", "transfer"] };
    const onlyBought: TokenCap = { ...cap(USDC), buyOnly: true };

    it("has to be listed, unless any token is allowed", () => {
      expect(reason(rule, swap)).toMatch(/does not allow buying this token/);
      expect(reason({ ...rule, anyToken: true }, swap)).toBeUndefined();
      expect(reason(everything, swap)).toBeUndefined();
      expect(reason({ ...rule, caps: [...rule.caps, cap(USDC, 1n)] }, swap)).toBeUndefined();
      expect(reason({ ...rule, caps: [...rule.caps, onlyBought] }, swap)).toBeUndefined();
      // The coin that pays the fees is always listed, so selling for it needs nothing more.
      const sale = { ...swap, spends: [{ token: USDC, amount: 1n }], buys: "native" };
      expect(reason({ ...rule, caps: [...rule.caps, cap(USDC, 1n)] }, sale)).toBeUndefined();
    });

    it("on another network does not count", () => {
      const elsewhere = { ...onlyBought, chain: "sepolia" };
      expect(reason({ ...rule, caps: [...rule.caps, elsewhere] }, swap)).toMatch(/buying/);
    });

    it("may be only bought: then it never leaves, not even with any token allowed", () => {
      const listed = { ...rule, caps: [...rule.caps, onlyBought] };
      const send = { ...pay, spends: [{ token: USDC, amount: 1n }] };
      const approval = {
        ...swap,
        spends: [],
        forSwap: { token: USDC, amount: 1n },
        buys: "native",
      };
      for (const each of [listed, { ...listed, anyToken: true }]) {
        expect(reason(each, send)).toMatch(/does not allow this token/);
        expect(reason(each, approval)).toMatch(/does not allow this token/);
      }
    });

    it("needs no amounts, so the rule can still last 30 days", () => {
      expect(notNarrow({ ...narrow, caps: [...narrow.caps, onlyBought] })).toBeUndefined();
      expect(notNarrow({ ...narrow, caps: [...narrow.caps, cap(USDC)] })).toMatch(/a limit per/);
    });
  });

  it("the preset still refuses the other vault, and bytes that do not do what they say", () => {
    expect(reason(everything, { ...pay, chain: "base" })).toMatch(/another vault/);
    expect(reason(everything, { ...pay, undecoded: "Differs." })).toBe("Differs.");
  });

  it("knows the owner's own wallets, and any recipient", () => {
    const own: Rule = {
      ...narrow,
      recipients: { any: false, ownWallets: true, addresses: [] },
    };
    expect(reason(own, { ...pay, recipient: OWN })).toBeUndefined();
    expect(reason(own, pay)).toMatch(/not an allowed recipient/);
    const any: Rule = { ...narrow, recipients: { any: true, ownWallets: false, addresses: [] } };
    expect(reason(any, { ...pay, recipient: STRANGER })).toBeUndefined();
  });

  it("follows a script through its changes unless its version is pinned", () => {
    const loose: Rule = { ...narrow, scripts: [{ id: "scr", name: "Script" }] };
    expect(reason(loose, { ...pay, script: { id: "scr", hash: "v2" } })).toBeUndefined();
  });

  it("needs the coin that pays the fee among its tokens", () => {
    const usdcOnly: Rule = { ...narrow, caps: [cap(USDC, 10n)] };
    const tx = { ...pay, spends: [{ token: USDC, amount: 1n }] };
    expect(reason(usdcOnly, tx)).toMatch(/does not include ETH/);
    expect(reason({ ...usdcOnly, caps: [cap(USDC, 10n), cap("native")] }, tx)).toBeUndefined();
  });

  it("counts fees over time, but not toward the amount per transaction", () => {
    expect(reason(narrow, { ...pay, costs: 150n })).toBeUndefined();
    expect(reason(narrow, { ...pay, costs: 151n })).toMatch(/250 ETH in 24 hours/);
    // A transaction that sends nothing still pays.
    expect(reason(narrow, { ...pay, spends: [], costs: 251n })).toMatch(/in 24 hours/);
  });

  it("counts a rolling 24 hours, and the total since it started, to the exact unit", () => {
    const spent = (amount: bigint, hoursAgo: number) => ({
      token: "native",
      amount,
      at: NOW - hoursAgo * HOUR,
    });
    const tx = { ...pay, costs: 0n };
    expect(reason(narrow, tx, ledger([spent(150n, 23)]))).toBeUndefined();
    expect(reason(narrow, tx, ledger([spent(151n, 23)]))).toMatch(/in 24 hours/);
    expect(reason(narrow, tx, ledger([spent(151n, 25)]))).toBeUndefined();
    expect(reason(narrow, tx, ledger([spent(300n, 25)]))).toBeUndefined();
    expect(reason(narrow, tx, ledger([spent(301n, 25)]))).toMatch(/400 ETH in total/);
    // Before it was last renewed: only the 24 hours would count it.
    expect(reason(narrow, tx, ledger([spent(400n, 101)]))).toBeUndefined();
  });

  it("holds the preset to its cap in dollars, and needs a value for that", () => {
    const capped: Rule = { ...everything, capMicroUsd: 100n };
    const used: RuleLedger = { ...ledger(), spentUsd: () => 60n };
    expect(reason(capped, { ...pay, value: 40n }, used)).toBeUndefined();
    expect(reason(capped, { ...pay, value: 41n }, used)).toMatch(/in 24 hours/);
    expect(reason(capped, pay, used)).toMatch(/no dollar price/);
    expect(reason(capped, { ...pay, value: { missing: "ETH" } }, used)).toMatch(/\(ETH\)/);
    expect(reason(everything, { ...pay, value: { missing: "ETH" } }, used)).toBeUndefined();
  });

  it("says when only an amount is in the way", () => {
    const tooMuch = { ...pay, spends: [{ token: "native", amount: 101n }] };
    expect(mismatch(narrow, tooMuch, ledger())?.cap).toBe(true);
    expect(mismatch(narrow, { ...pay, walletId: "w2" }, ledger())?.cap).toBe(false);
  });

  it("covers nothing outside its fields, whatever is asked (10,000 random pairs)", () => {
    // A fixed seed: a failure repeats.
    let seed = 20_261_228;
    const random = (below: number): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return (seed >>> 8) % below;
    };
    const pick = <T>(from: readonly T[]): T => from[random(from.length)] as T;
    const some = <T>(from: readonly T[]): T[] => {
      const chosen = from.filter(() => random(2) === 0);
      return chosen.length > 0 ? chosen : [pick(from)];
    };
    const chains = [BASE, "anvil-polygon-fork", "sepolia", "base"];
    const tokens = ["native", USDC];
    const people = [OWN, FRIEND, STRANGER];
    let covered = 0;
    for (let round = 0; round < 10_000; round += 1) {
      const rule: Rule = {
        name: "Random",
        vault: pick(["development", "development", "mainnet"] as const),
        networks: pick(["all", some(chains)] as const),
        wallets: pick(["any", some(["w1", "w2"])] as const),
        actions: pick(["any", some(RULE_ACTIONS)] as const),
        anyToken: random(2) === 0,
        caps: some(tokens).map((token) =>
          token !== "native" && random(3) === 0
            ? { ...cap(token), buyOnly: true }
            : cap(token, BigInt(random(9)), BigInt(random(20))),
        ),
        recipients: {
          any: random(3) === 0,
          ownWallets: random(2) === 0,
          addresses: random(2) === 0 ? some(people) : [],
        },
        scripts: pick(["any", [{ id: "a", name: "A", hash: "1" }]] as const),
        overrideLimits: false,
      };
      const recipient = pick([undefined, ...people]);
      const tx: TxFacts = {
        chain: pick(chains),
        walletId: pick(["w1", "w2"]),
        walletAddress: OWN,
        actions: pick([[pick(RULE_ACTIONS)], ["bundle", pick(RULE_ACTIONS)]]),
        undecoded: pick([undefined, undefined, undefined, "Differs."]),
        recipient,
        spends: some(tokens).map((token) => ({ token, amount: BigInt(random(9)) })),
        forSwap: undefined,
        buys: pick([undefined, ...tokens]),
        costs: BigInt(random(3)),
        script: { id: pick(["a", "b"]), hash: pick(["1", "2"]) },
      };
      const before = BigInt(random(12));
      const used: RuleLedger = { ...ledger(), spent: () => before };
      if (mismatch(rule, tx, used) !== undefined) {
        continue;
      }
      covered += 1;
      // Said again in other words, field by field.
      expect(tx.chain === "base" ? "mainnet" : "development").toBe(rule.vault);
      expect(rule.networks === "all" || new Set(rule.networks).has(tx.chain)).toBe(true);
      expect(rule.wallets === "any" || new Set(rule.wallets).has(tx.walletId)).toBe(true);
      const allowed: ReadonlySet<string> = new Set(
        rule.actions === "any" ? RULE_ACTIONS : rule.actions,
      );
      expect(tx.actions.filter((action) => !allowed.has(action))).toEqual([]);
      expect(tx.undecoded).toBeUndefined();
      expect(rule.scripts === "any" || (tx.script.id === "a" && tx.script.hash === "1")).toBe(true);
      const receivers = new Set([
        ...rule.recipients.addresses,
        ...(rule.recipients.ownWallets ? [OWN] : []),
        ...(rule.recipients.any ? people : []),
      ]);
      expect(recipient === undefined || receivers.has(recipient)).toBe(true);
      const limitOf = (token: string): TokenCap | undefined =>
        rule.caps.find((each) => each.token === token && each.chain === tx.chain);
      expect(tx.buys === undefined || rule.anyToken || limitOf(tx.buys) !== undefined).toBe(true);
      for (const { token, amount } of tx.spends) {
        const limit = limitOf(token);
        expect(rule.anyToken || limit !== undefined).toBe(true);
        expect(limit?.buyOnly).toBeUndefined();
        expect(amount <= (limit?.perTx ?? amount)).toBe(true);
        const fee = token === "native" ? tx.costs : 0n;
        expect(before + amount + fee <= (limit?.perDay ?? 1_000n)).toBe(true);
      }
    }
    // Enough of them matched for the checks above to mean something.
    expect(covered).toBeGreaterThan(100);
  });
});

describe("how long a rule may last", () => {
  it("30 days only when the most it can move is known", () => {
    expect(notNarrow(narrow)).toBeUndefined();
    expect(maxHours(narrow)).toBe(30 * 24);
    const wider: [Partial<Rule>, RegExp][] = [
      [{ networks: "all" }, /one network/],
      [{ networks: [BASE, "sepolia"] }, /one network/],
      [{ wallets: "any" }, /one wallet/],
      [{ wallets: ["w1", "w2"] }, /one wallet/],
      [{ actions: "any" }, /actions/],
      [{ anyToken: true }, /tokens/],
      [{ caps: [cap("native", 1n, 2n)] }, /in total/],
      [{ caps: [cap("native", undefined, 2n, 3n)] }, /per transaction/],
    ];
    for (const [change, message] of wider) {
      expect(notNarrow({ ...narrow, ...change })).toMatch(message);
      expect(maxHours({ ...narrow, ...change })).toBe(7 * 24);
    }
  });

  it("ranks rules by how many fields say any", () => {
    expect(breadth(narrow)).toBe(0);
    expect(breadth({ ...narrow, scripts: "any" })).toBe(1);
    expect(breadth(everything)).toBe(7);
  });
});
