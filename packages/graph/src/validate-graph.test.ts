import { describe, expect, it } from "vitest";
import { z } from "zod";
import { GraphSchema, type Graph, type GraphInput } from "./graph-schema";
import type { ExecFlow, NodeCatalog, NodePins, NodeSpec } from "./node-spec";
import { pin, pinLabel } from "./pins";
import type { VaultKind } from "./chains";
import { validateGraph, type GraphIssue, type ValidateOptions } from "./validate-graph";

function spec(type: string, pins: NodePins, flow: ExecFlow = { kind: "one" }): NodeSpec {
  return {
    type,
    title: type,
    category: "test",
    description: "",
    example: "",
    sideEffect: "none",
    flow,
    config: z.object({ size: z.number().optional(), chain: z.string().optional() }),
    pins: () => pins,
  };
}

const exec = pin.exec();
const SPECS = [
  spec("start", { inputs: {}, outputs: { exec } }),
  spec("act", {
    inputs: {
      exec,
      n: pin.number({ optional: true }),
      to: pin.wallet({ optional: true, accepts: ["address"] }),
    },
    outputs: { exec, n: pin.number() },
  }),
  spec("need", { inputs: { exec, n: pin.number({ label: "Count" }) }, outputs: { exec } }),
  spec("branch", { inputs: { exec }, outputs: { yes: exec, no: exec } }),
  spec("seq", { inputs: { exec }, outputs: { a: exec, b: exec } }, { kind: "all" }),
  spec(
    "loop",
    { inputs: { exec }, outputs: { each: exec, done: exec, index: pin.number() } },
    { kind: "loop", body: "each", completed: "done" },
  ),
  spec("pure", {
    inputs: { n: pin.number({ optional: true }) },
    outputs: { n: pin.number(), text: pin.string() },
  }),
];
const catalog: NodeCatalog = { get: (type) => SPECS.find((s) => s.type === type) };

type NodeDef = [id: string, type: string, extra?: Partial<GraphInput["nodes"][number]>];

/** Wires are written "from.pin>to.pin". */
function graph(nodes: NodeDef[], wires: string[] = [], extra: Partial<GraphInput> = {}): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "g",
    name: "g",
    settings: {},
    nodes: nodes.map(([id, type, more]) => ({ id, type, position: { x: 0, y: 0 }, ...more })),
    edges: wires.map((wire, i) => {
      const [from = "", to = ""] = wire.split(">");
      const [fromNode = "", fromPin = ""] = from.split(".");
      const [toNode = "", toPin = ""] = to.split(".");
      return {
        id: `e${String(i)}`,
        from: { node: fromNode, pin: fromPin },
        to: { node: toNode, pin: toPin },
      };
    }),
    ...extra,
  });
}

const check = (g: Graph, options?: ValidateOptions): GraphIssue[] =>
  validateGraph(g, catalog, options);
const codes = (g: Graph, options?: ValidateOptions): string[] =>
  check(g, options).map((i) => `${i.severity}:${i.code}`);

describe("validateGraph", () => {
  it("accepts a valid graph", () => {
    expect(
      check(
        graph(
          [
            ["s", "start"],
            ["a", "act"],
            ["p", "pure"],
            ["n", "need"],
          ],
          ["s.exec>a.exec", "a.exec>n.exec", "a.n>p.n", "p.n>n.n"],
        ),
      ),
    ).toEqual([]);
  });

  it("reports a removed wallet where a block names it, with the wallet to restore", () => {
    const main = {
      family: "evm",
      id: "w-main",
      address: "0x1000000000000000000000000000000000000001",
      label: "Main",
    };
    const g = graph(
      [
        ["s", "start"],
        ["a", "act", { literals: { to: main } }],
        ["off", "act", { literals: { to: main } }],
      ],
      ["s.exec>a.exec"],
    );
    const archivedWallet = (id: string): string | undefined =>
      id === "w-main" ? "Main" : undefined;
    const removed = check(g, { archivedWallet }).filter(({ code }) => code === "archived-wallet");
    expect(removed).toEqual([
      {
        severity: "error",
        code: "archived-wallet",
        nodeId: "a",
        pinId: "to",
        walletId: "w-main",
        message:
          "act: Main was removed from Hilo. Restore it to use it again, or choose another wallet.",
      },
      // A block no trigger reaches only warns, as for every other problem.
      expect.objectContaining({ severity: "warning", nodeId: "off" }),
    ]);
    // Without the editor's list of removed wallets nothing is reported.
    expect(codes(g)).not.toContain("error:archived-wallet");
  });

  it("reports a wallet Hilo does not have at all, only when told which ones it has", () => {
    const gone = {
      family: "evm",
      id: "w-gone",
      address: "0x1000000000000000000000000000000000000002",
      label: "Main",
    };
    const g = graph(
      [
        ["s", "start"],
        ["a", "act", { literals: { to: gone } }],
      ],
      ["s.exec>a.exec"],
    );
    const unknownWallet = (id: string): boolean => id === "w-gone";
    expect(check(g, { unknownWallet }).filter(({ code }) => code === "unknown-wallet")).toEqual([
      {
        severity: "error",
        code: "unknown-wallet",
        nodeId: "a",
        pinId: "to",
        walletId: "w-gone",
        message:
          "act: this wallet is not in Hilo (the development vault was reset, or the script comes from another vault). Choose another wallet.",
      },
    ]);
    // A removed wallet says so instead; without the list nothing is reported.
    const both = check(g, { unknownWallet, archivedWallet: () => "Main" }).map(({ code }) => code);
    expect(both).toContain("archived-wallet");
    expect(both).not.toContain("unknown-wallet");
    expect(codes(g)).not.toContain("error:unknown-wallet");
  });

  it("keeps the wallets of the two vaults apart, by the script's network", () => {
    const main = {
      family: "evm",
      id: "w-main",
      address: "0x1000000000000000000000000000000000000001",
      label: "Main",
    };
    const g = graph(
      [
        ["s", "start"],
        ["a", "act", { literals: { to: main } }],
      ],
      ["s.exec>a.exec"],
    );
    const on = (chainDefault: Graph["settings"]["chainDefault"], vault: VaultKind) =>
      check({ ...g, settings: { ...g.settings, chainDefault } }, { walletVault: () => vault })
        .filter(({ code }) => code === "other-vault")
        .map(({ message }) => message);
    expect(on("base-sepolia", "development")).toEqual([]);
    expect(on("base", "mainnet")).toEqual([]);
    expect(on("base", "development")).toEqual([
      "act: this is a development wallet, and the script runs on Base mainnet. Choose a mainnet wallet.",
    ]);
    expect(on("base-sepolia", "mainnet")).toEqual([
      "act: this is a mainnet wallet, and the script runs on Base Sepolia. Choose a development wallet.",
    ]);
  });

  it("requires a trigger", () => {
    expect(codes(graph([["a", "act"]]))).toContain("error:no-trigger");
  });

  it("reports unknown blocks and invalid settings", () => {
    const issues = check(
      graph([
        ["s", "start"],
        ["x", "ghost"],
        ["a", "act", { config: { size: "big" } }],
      ]),
    );
    expect(issues.map((i) => [i.code, i.nodeId])).toEqual([
      ["unknown-node-type", "x"],
      ["invalid-config", "a"],
    ]);
    expect(issues[1]?.message).toMatch(/size/);
  });

  it("explains a missing required input, and accepts a wire, a literal or nothing if unreached", () => {
    const missing = check(
      graph(
        [
          ["s", "start"],
          ["n", "need"],
        ],
        ["s.exec>n.exec"],
      ),
    );
    expect(missing).toMatchObject([
      {
        severity: "error",
        code: "missing-input",
        nodeId: "n",
        pinId: "n",
        message: "need › Count is required: connect a number or set a value.",
      },
    ]);
    expect(
      codes(
        graph(
          [
            ["s", "start"],
            ["n", "need", { literals: { n: 4 } }],
          ],
          ["s.exec>n.exec"],
        ),
      ),
    ).toEqual([]);
    expect(
      codes(
        graph([
          ["s", "start"],
          ["n", "need"],
        ]),
      ),
    ).toEqual(["warning:missing-input", "warning:unreachable"]);
  });

  it("rejects invalid literals but takes literals of an accepted type", () => {
    const withTo = (to: string): Graph =>
      graph(
        [
          ["s", "start"],
          ["a", "act", { literals: { to } }],
        ],
        ["s.exec>a.exec"],
      );
    expect(codes(withTo("nope"))).toEqual(["error:invalid-literal"]);
    expect(codes(withTo("0x1111111111111111111111111111111111111111"))).toEqual([]);
  });

  it("rejects incompatible wires, missing pins and missing blocks", () => {
    expect(
      codes(
        graph(
          [
            ["s", "start"],
            ["a", "act"],
            ["p", "pure"],
          ],
          ["s.exec>a.exec", "p.text>a.n", "p.ghost>a.to", "p.n>a.ghost", "zzz.n>a.n", "a.n>zzz.n"],
        ),
      ),
    ).toEqual(
      expect.arrayContaining([
        "error:incompatible-types",
        "error:missing-pin",
        "error:missing-node",
      ]),
    );
  });

  it("allows one wire per exec output and per data input", () => {
    expect(
      codes(
        graph(
          [
            ["s", "start"],
            ["a", "act"],
            ["b", "act"],
            ["p", "pure"],
          ],
          ["s.exec>a.exec", "s.exec>b.exec", "p.n>a.n", "p.n>a.n"],
        ),
      ).filter((c) => c === "error:multiple-wires"),
    ).toHaveLength(2);
  });

  it("rejects exec cycles, even through a loop block", () => {
    expect(
      codes(
        graph(
          [
            ["s", "start"],
            ["l", "loop"],
            ["a", "act"],
          ],
          ["s.exec>l.exec", "l.each>a.exec", "a.exec>l.exec"],
        ),
      ),
    ).toContain("error:exec-cycle");
  });

  it("rejects data cycles between pure blocks, but not loops through a latched output", () => {
    expect(
      codes(
        graph(
          [
            ["s", "start"],
            ["p", "pure"],
            ["q", "pure"],
          ],
          ["p.n>q.n", "q.n>p.n"],
        ),
      ),
    ).toContain("error:data-cycle");
    expect(
      codes(
        graph(
          [
            ["s", "start"],
            ["a", "act"],
            ["p", "pure"],
          ],
          ["s.exec>a.exec", "a.n>p.n", "p.n>a.n"],
        ),
      ),
    ).toEqual(["warning:maybe-unset"]);
  });

  it("reports duplicate IDs and variables", () => {
    const g = graph(
      [
        ["s", "start"],
        ["s", "start"],
      ],
      [],
      {
        variables: [
          { name: "x", type: "number" },
          { name: "x", type: "string" },
        ],
      },
    );
    expect(codes(g)).toEqual(["error:duplicate-id", "error:duplicate-variable"]);
  });

  it("locks mainnet unless it is enabled", () => {
    const g = graph([["s", "start", { config: { chain: "base" } }]]);
    expect(check(g, { mode: "mainnet" })).toMatchObject([
      { code: "mainnet-disabled", nodeId: "s" },
    ]);
    expect(codes(g, { mode: "mainnet", mainnetEnabled: true })).toEqual([]);
    expect(codes(g, { mode: "testnet" })).toEqual([]);
  });
});

describe("values that may be unset", () => {
  const warns = (nodes: NodeDef[], wires: string[]): boolean =>
    codes(graph([["s", "start"], ...nodes], wires)).includes("warning:maybe-unset");

  it("is fine when the source always runs first", () => {
    expect(
      warns(
        [
          ["a", "act"],
          ["b", "act"],
        ],
        ["s.exec>a.exec", "a.exec>b.exec", "a.n>b.n"],
      ),
    ).toBe(false);
  });

  it("warns when only one branch sets it, not when both merge after it", () => {
    const branch: NodeDef[] = [
      ["b", "branch"],
      ["x", "act"],
      ["m", "act"],
    ];
    const wires = ["s.exec>b.exec", "b.yes>x.exec", "x.exec>m.exec", "b.no>m.exec"];
    expect(warns(branch, [...wires, "x.n>m.n"])).toBe(true);
  });

  it("knows Sequence finishes one chain before the next", () => {
    const nodes: NodeDef[] = [
      ["q", "seq"],
      ["x", "act"],
      ["y", "act"],
    ];
    const wires = ["s.exec>q.exec", "q.a>x.exec", "q.b>y.exec"];
    expect(warns(nodes, [...wires, "x.n>y.n"])).toBe(false);
    expect(warns(nodes, [...wires, "y.n>x.n"])).toBe(true);
  });

  it("warns after a loop body (it may run zero times), but not for the loop index", () => {
    const nodes: NodeDef[] = [
      ["l", "loop"],
      ["x", "act"],
      ["y", "act"],
    ];
    const wires = ["s.exec>l.exec", "l.each>x.exec", "l.done>y.exec"];
    expect(warns(nodes, [...wires, "x.n>y.n"])).toBe(true);
    expect(warns(nodes, [...wires, "l.index>x.n", "l.index>y.n"])).toBe(false);
  });

  it("sees through pure blocks", () => {
    expect(
      warns(
        [
          ["a", "act"],
          ["b", "act"],
          ["p", "pure"],
        ],
        ["s.exec>a.exec", "a.exec>b.exec", "b.n>p.n", "p.n>a.n"],
      ),
    ).toBe(true);
  });

  it("tracks chains inside a sequence that branch, loop and nest", () => {
    const nodes: NodeDef[] = [
      ["q", "seq"],
      ["b", "branch"],
      ["x", "act"],
      ["y", "act"],
      ["l", "loop"],
      ["z", "act"],
    ];
    const wires = [
      "s.exec>q.exec",
      "q.a>b.exec",
      "b.yes>x.exec",
      "q.b>l.exec",
      "l.each>y.exec",
      "l.done>z.exec",
    ];
    expect(warns(nodes, [...wires, "x.n>z.n"])).toBe(true);
    expect(warns(nodes, [...wires, "l.index>z.n"])).toBe(false);
  });
});

describe("pinLabel", () => {
  it("uses the label or spells out the name", () => {
    expect(pinLabel("fromWallet", pin.wallet())).toBe("From wallet");
    expect(pinLabel("x", pin.exec({ label: "Then" }))).toBe("Then");
  });
});
