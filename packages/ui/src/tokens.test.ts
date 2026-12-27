import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast";

const css = readFileSync(new URL("./tokens.css", import.meta.url), "utf8");
const tokens = new Map<string, string>();
for (const match of css.matchAll(/--color-([a-z0-9-]+):\s*(#[0-9a-f]{6})\s*;/gi)) {
  if (match[1] !== undefined && match[2] !== undefined) {
    tokens.set(match[1], match[2]);
  }
}

function color(name: string): string {
  const value = tokens.get(name);
  if (value === undefined) {
    throw new Error(`Token --color-${name} is missing from tokens.css`);
  }
  return value;
}

type Pair = [foreground: string, background: string, minimum: number];

const TEXT = 4.5; // WCAG 1.4.3 (normal text)
const GRAPHIC = 3; // WCAG 1.4.11 (UI components and graphics)

const SURFACES = ["bg", "chrome", "panel", "panel-2", "canvas", "node", "field"];
const CATEGORIES = [
  "triggers",
  "flow",
  "wallets",
  "actions",
  "tokens",
  "safety",
  "lists",
  "data",
  "output",
];
const MODES = ["simulation", "fork", "testnet", "mainnet"];
const STATUS = ["ok", "info", "warn", "danger", "brand"];
const PINS = [
  "exec",
  "wallet",
  "amount",
  "number",
  "address",
  "chain",
  "token",
  "boolean",
  "string",
  "txhash",
];

const PAIRS: Pair[] = [
  ...SURFACES.flatMap((s): Pair[] => [
    ["ink", s, TEXT],
    ["ink-soft", s, TEXT],
    ["muted", s, TEXT],
  ]),
  ["faint", "chrome", TEXT],
  ["faint", "panel", TEXT],
  ...STATUS.map((c): Pair => [c, "chrome", TEXT]),
  ...CATEGORIES.map((c): Pair => ["on-fill", `cat-${c}-fill`, TEXT]),
  ["on-fill", "go", TEXT],
  ["on-fill", "go-hover", TEXT],
  ...MODES.flatMap((m): Pair[] => [
    [`mode-${m}`, "chrome", TEXT],
    [`mode-${m}`, "panel-2", TEXT],
  ]),
  // The mainnet band and dialog bar: their text, and the fill against what is around it.
  ["on-fill", "mainnet", TEXT],
  ["mainnet", "chrome", GRAPHIC],
  ...CATEGORIES.map((c): Pair => [`cat-${c}`, "panel-2", GRAPHIC]),
  ...PINS.flatMap((p): Pair[] => [
    [`pin-${p}`, "node", GRAPHIC],
    [`pin-${p}`, "canvas", GRAPHIC],
  ]),
];

describe("design tokens", () => {
  it("defines every color token referenced by the contrast pairs", () => {
    for (const [fg, bg] of PAIRS) {
      expect(tokens.has(fg), `--color-${fg}`).toBe(true);
      expect(tokens.has(bg), `--color-${bg}`).toBe(true);
    }
  });

  it.each(PAIRS)("%s on %s meets %d:1", (fg, bg, min) => {
    expect(contrastRatio(color(fg), color(bg))).toBeGreaterThanOrEqual(min);
  });
});

describe("contrastRatio", () => {
  it("is 21 for black on white and symmetric", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 5);
  });

  it("rejects malformed colors", () => {
    expect(() => contrastRatio("red", "#000000")).toThrow(/#rrggbb/);
  });
});
