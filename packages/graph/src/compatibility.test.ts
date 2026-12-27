import { describe, expect, it } from "vitest";
import { parseAmount } from "./amount";
import { chainRef, findChain, nativeToken, requireChain } from "./chains";
import { connectionKind, convertValue, listHint } from "./compatibility";
import { PIN_TYPES, type PinType } from "./pin-types";
import {
  MAX_LIST_ITEMS,
  decodeValue,
  encodeValue,
  type SolanaAddress,
  type SolanaTokenRef,
  type TypedValue,
} from "./values";

const ADDRESS = "0x1111111111111111111111111111111111111111";
const HASH = `0x${"ab".repeat(32)}` as const;
const ETH = nativeToken("base-sepolia");
const SOL_ADDRESS = "5vftMkHL72JaJG6ExQfGAsT2uGVHpRR7oTNUPMs68Y2N" as SolanaAddress;
const SIGNATURE =
  "4p5dWE6RH8spN2VCrYev43NYAJahgsWtQVDLSqwzhXaxYJ622Qd4AHC8jF3FZWn8gDGofewBjFVecsdWr1NSjNL5";
/** A sample mint (any valid address works for encoding tests). */
const TEST_MINT: SolanaTokenRef = {
  family: "solana",
  chain: "solana-devnet",
  address: "GcXbfQ5yY3uxCyBNDPBbR5FjumHf89E7YHXuULfGDBBv" as SolanaAddress,
  symbol: "TEST",
  decimals: 6,
  program: "token",
};

const SAMPLES: TypedValue[] = [
  { type: "wallet", value: { family: "evm", id: "w1", address: ADDRESS, label: "Main" } },
  { type: "amount", value: parseAmount("5.5", ETH) },
  { type: "number", value: 1.5 },
  { type: "address", value: ADDRESS },
  { type: "chain", value: chainRef("base-sepolia") },
  { type: "token", value: { ...ETH, address: ADDRESS, symbol: "TEST" } },
  { type: "boolean", value: true },
  { type: "string", value: "hi" },
  { type: "txHash", value: { family: "evm", chainId: 84532, hash: HASH } },
  {
    type: "wallet",
    value: { family: "solana", id: "w2", address: SOL_ADDRESS, label: "Main (Solana)" },
  },
  { type: "address", value: SOL_ADDRESS },
  { type: "chain", value: chainRef("solana-devnet") },
  { type: "token", value: TEST_MINT },
  { type: "amount", value: parseAmount("1.25", TEST_MINT) },
  { type: "txHash", value: { family: "solana", chain: "solana-devnet", hash: SIGNATURE } },
  {
    type: "list<wallet>",
    value: [{ family: "solana", id: "w2", address: SOL_ADDRESS, label: "Main (Solana)" }],
  },
  { type: "list<token>", value: [TEST_MINT] },
  { type: "list<amount>", value: [parseAmount("1.25", TEST_MINT), parseAmount("2", TEST_MINT)] },
  { type: "list<address>", value: [SOL_ADDRESS] },
  { type: "list<number>", value: [1, 2.5] },
  { type: "list<string>", value: [] },
];

const ALLOWED = new Set([
  "number>string",
  "boolean>string",
  "address>string",
  "txHash>string",
  "amount>string",
  "wallet>address",
  "token>address",
  "list<wallet>>list<address>",
  "list<token>>list<address>",
]);

describe("connection matrix", () => {
  const pairs = PIN_TYPES.flatMap((from) => PIN_TYPES.map((to): [PinType, PinType] => [from, to]));

  it.each(pairs)("%s → %s", (from, to) => {
    const expected =
      from === to ? "same" : ALLOWED.has(`${from}>${to}`) ? "convert" : "incompatible";
    expect(connectionKind(from, to)).toBe(expected);
  });

  it("honors extra accepted types, but never for exec", () => {
    expect(connectionKind("address", "wallet", ["address"])).toBe("same");
    expect(connectionKind("exec", "wallet", ["address"])).toBe("incompatible");
  });
});

describe("convertValue agrees with the matrix", () => {
  for (const sample of SAMPLES) {
    for (const to of PIN_TYPES) {
      if (to === "exec") {
        continue;
      }
      it(`${sample.type} → ${to}`, () => {
        if (connectionKind(sample.type, to) === "incompatible") {
          expect(() => convertValue(sample, to)).toThrow(/cannot be used/);
        } else {
          expect(convertValue(sample, to).type).toBe(to);
        }
      });
    }
  }

  it("formats amounts and hashes as text", () => {
    expect(convertValue({ type: "amount", value: parseAmount("5.5", ETH) }, "string").value).toBe(
      "5.5 ETH",
    );
    expect(
      convertValue({ type: "txHash", value: { chainId: 1, hash: HASH } }, "string").value,
    ).toBe(HASH);
  });

  it("rejects the native coin as an address", () => {
    expect(() => convertValue({ type: "token", value: ETH }, "address")).toThrow(/native coin/);
  });

  it("converts lists item by item, with the same rules", () => {
    const tokens: TypedValue = { type: "list<token>", value: [TEST_MINT, TEST_MINT] };
    expect(convertValue(tokens, "list<address>").value).toEqual([
      TEST_MINT.address,
      TEST_MINT.address,
    ]);
    const coins: TypedValue = { type: "list<token>", value: [nativeToken("solana-devnet")] };
    expect(() => convertValue(coins, "list<address>")).toThrow(/native coin/);
  });

  it("says how to join a value and a list", () => {
    expect(listHint("wallet", "list<wallet>")).toMatch(/Make List/);
    expect(listHint("list<wallet>", "wallet")).toMatch(/For Each/);
    expect(listHint("number", "list<wallet>")).toBe("");
  });

  it("keeps accepted types untouched", () => {
    const typed: TypedValue = { type: "address", value: ADDRESS };
    expect(convertValue(typed, "wallet", ["address"])).toBe(typed);
  });
});

describe("value encoding", () => {
  it.each([...SAMPLES, { type: "token", value: nativeToken("solana-devnet") } as const])(
    "round-trips $type through JSON",
    (typed) => {
      const json: unknown = JSON.parse(JSON.stringify(encodeValue(typed).value));
      expect(decodeValue(typed.type, json)).toEqual({ ok: true, typed });
    },
  );

  it("explains that a native coin has no token address, per family", () => {
    expect(() =>
      convertValue({ type: "token", value: nativeToken("solana-devnet") }, "address"),
    ).toThrow(/SOL is the native coin and has no mint address\. Use an SPL token\./);
    expect(() => convertValue({ type: "token", value: ETH }, "address")).toThrow(
      /Use an ERC-20 token/,
    );
  });

  it.each([
    ["number", Number.NaN],
    ["number", Number.POSITIVE_INFINITY],
    ["address", "0x123"],
    ["address", "5vftMkHL72JaJG6"],
    ["token", { ...TEST_MINT, program: undefined }],
    ["token", { ...nativeToken("solana-devnet"), program: "token" }],
    ["token", { ...TEST_MINT, chain: "base-sepolia" }],
    [
      "wallet",
      {
        family: "solana",
        id: "w",
        address: "0x1111111111111111111111111111111111111111",
        label: "",
      },
    ],
    ["txHash", { family: "solana", chain: "solana-devnet", hash: "abc" }],
    ["amount", { raw: "-1", decimals: 18, token: ETH }],
    ["amount", { raw: "1.5", decimals: 18, token: ETH }],
    ["amount", { raw: 1, decimals: 18, token: ETH }],
    ["amount", { raw: "1", decimals: 6, token: ETH }],
    ["txHash", { chainId: 1, hash: "0x12" }],
    ["list<address>", [ADDRESS, SOL_ADDRESS]],
    ["list<token>", [TEST_MINT, ETH]],
    ["list<address>", ADDRESS],
    ["list<number>", [1, "2"]],
    ["list<number>", Array.from({ length: MAX_LIST_ITEMS + 1 }, () => 1)],
  ] as const)("rejects an invalid %s", (type, json) => {
    expect(decodeValue(type, json).ok).toBe(false);
  });

  it("never keeps unknown fields, so key material cannot ride along on a wallet", () => {
    const result = decodeValue("wallet", {
      id: "w",
      address: ADDRESS,
      label: "x",
      privateKey: "secret",
    });
    expect(JSON.stringify(result)).not.toContain("secret");
  });
});

describe("known chains", () => {
  it("looks up by key and ID", () => {
    expect(findChain(84532)?.key).toBe("base-sepolia");
    expect(chainRef("sepolia")).toEqual({ family: "evm", chainId: 11155111, key: "sepolia" });
    expect(chainRef("solana-devnet")).toEqual({ family: "solana", key: "solana-devnet" });
    expect(findChain("solana-fork")?.family).toBe("solana");
  });

  it("explains unknown chains", () => {
    expect(() => requireChain("nope")).toThrow(/Use one of: .*base-sepolia/);
  });
});
