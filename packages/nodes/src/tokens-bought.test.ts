import {
  GraphSchema,
  STABLECOINS,
  encodeValue,
  type Graph,
  type GraphInput,
  type TokenRef,
  type WalletRef,
} from "@hilo/graph";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { TEMPLATES } from "./templates/templates";
import { tokensBought } from "./tokens-bought";

const A = "0x1212121212121212121212121212121212121212";
const B = "0x3434343434343434343434343434343434343434";
const FORK = "anvil-base-fork";
const token = (value: TokenRef) => z.json().parse(encodeValue({ type: "token", value }).value);
const other: TokenRef = {
  family: "evm",
  chainId: 31337,
  address: A,
  symbol: "OTHER",
  decimals: 18,
};
const usdc = STABLECOINS[FORK] ?? other;

type Block = Partial<GraphInput["nodes"][number]> & { readonly id: string; readonly type: string };
type Wire = readonly [from: string, fromPin: string, to: string, toPin: string];

function script(nodes: readonly Block[], wires: readonly Wire[] = []): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "scr",
    name: "Script",
    settings: { chainDefault: FORK },
    nodes: nodes.map((node) => ({ position: { x: 0, y: 0 }, ...node })),
    edges: wires.map(([from, fromPin, to, toPin], at) => ({
      id: `e${String(at)}`,
      from: { node: from, pin: fromPin },
      to: { node: to, pin: toPin },
    })),
  });
}

const buy = { id: "buy", type: "action.buyToken" };

describe("the tokens a script buys", () => {
  it("reads one typed into the block, on each version of its network", () => {
    const graph = script([{ ...buy, literals: { token: token(usdc) } }]);
    expect(tokensBought(graph, FORK)).toEqual([usdc.address]);
    expect(tokensBought(graph, "base")).toEqual([STABLECOINS.base?.address]);
    expect(tokensBought(graph, "base-sepolia")).toEqual([STABLECOINS["base-sepolia"]?.address]);
  });

  it("follows wires through Token blocks, reroutes, lists, loops and variables", () => {
    const named = (address: string, id = "token"): Block => ({
      id,
      type: "data.token",
      config: { address },
    });
    expect(
      tokensBought(script([buy, named(A)], [["token", "token", "buy", "token"]]), FORK),
    ).toEqual([A]);
    const reroute: Block = { id: "r", type: "core.reroute", config: { type: "token" } };
    expect(
      tokensBought(
        script(
          [buy, named(A), reroute],
          [
            ["token", "token", "r", "in"],
            ["r", "out", "buy", "token"],
          ],
        ),
        FORK,
      ),
    ).toEqual([A]);
    const loop: Block = { id: "each", type: "flow.forEach", config: { type: "token" } };
    const make: Block = { id: "make", type: "list.make", config: { type: "token", items: 2 } };
    const list: Block = { id: "list", type: "list.tokens", config: { addresses: [B, "native"] } };
    expect(
      tokensBought(
        script(
          [buy, loop, make, list, named(A)],
          [
            ["token", "token", "make", "item1"],
            ["list", "tokens", "make", "item2"],
            ["make", "list", "each", "list"],
            ["each", "item", "buy", "token"],
          ],
        ),
        FORK,
      ),
    ).toEqual([A, B]);
    const variable = { name: "what", type: "token" };
    expect(
      tokensBought(
        script(
          [
            buy,
            named(A),
            { id: "set", type: "output.setVariable", config: variable },
            { id: "get", type: "output.getVariable", config: variable },
          ],
          [
            ["token", "token", "set", "value"],
            ["get", "value", "buy", "token"],
          ],
        ),
        FORK,
      ),
    ).toEqual([A]);
  });

  it("counts what a sale is paid in, but not the coin, and lists each token once", () => {
    const sell = { type: "action.sellToken", literals: { receive: token(usdc) } };
    expect(
      tokensBought(
        script([
          { ...sell, id: "s1" },
          { ...sell, id: "s2", type: "action.sellBatch" },
          { id: "s3", type: "action.sellToken" },
        ]),
        FORK,
      ),
    ).toEqual([usdc.address]);
  });

  it("leaves out a token not chosen yet, or of another network", () => {
    const empty: Block = { id: "token", type: "data.token", config: { address: "" } };
    expect(tokensBought(script([buy, empty], [["token", "token", "buy", "token"]]), FORK)).toEqual(
      [],
    );
    const graph = script([{ ...buy, literals: { token: token(other) } }]);
    expect(tokensBought(graph, FORK)).toEqual([A]);
    expect(tokensBought(graph, "base-sepolia")).toEqual([]);
  });

  it("reads the templates", () => {
    const wallet: WalletRef = { id: "w", label: "Main", family: "evm", address: B };
    const bought = TEMPLATES.filter(({ family }) => family === "evm").map((template) => [
      template.id,
      tokensBought(template.build({ main: wallet, savings: wallet }, "scr", "base"), "base"),
    ]);
    expect(Object.fromEntries(bought)).toMatchObject({
      "weekly-dca": [STABLECOINS.base?.address],
      // Its token is left for you to paste.
      "safe-buy": [],
    });
  });
});
