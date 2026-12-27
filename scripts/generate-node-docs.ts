// Writes docs/NODES.md from the node registry. With --check, fails if the file is out of date.
import { PIN_TYPES, isExecPin, pinLabel, type PinMap } from "@hilo/graph";
import { NODE_CATEGORIES, nodeRegistry } from "@hilo/nodes";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";
import { z } from "zod";

const TARGET = fileURLToPath(new URL("../docs/NODES.md", import.meta.url));

/** Config that lets nodes with required settings show their pins. */
const SAMPLE_CONFIG = { name: "value", walletId: "w0" };

const SIDE_EFFECTS = {
  none: "none",
  read: "reads the network or your wallets",
  "onchain-write": "sends transactions",
  external: "changes something outside the script",
} as const;

const PIN_HELP: Record<(typeof PIN_TYPES)[number], string> = {
  exec: "Execution order (no value)",
  wallet: "A wallet reference (never key material)",
  amount: "Exact token amount (bigint + decimals + token)",
  number: "Counts, indices, percentages, seconds",
  address: "An EVM or Solana address",
  chain: "A network",
  token: "A token (contract address or native coin)",
  boolean: "True or false",
  string: "Text",
  txHash: "A transaction hash (renders as an explorer link)",
  "list<wallet>": "Several wallets of one family",
  "list<token>": "Several tokens of one family",
  "list<amount>": "Several token amounts",
  "list<address>": "Several addresses (a list of wallets or tokens fits too)",
  "list<number>": "Several numbers",
  "list<string>": "Several texts",
};

function escapeCell(text: string): string {
  return text.replaceAll("|", "\\|");
}

function pinTable(title: string, pins: PinMap): string {
  const rows = Object.entries(pins).map(([id, pin]) => {
    if (isExecPin(pin)) {
      return `| ${pinLabel(id, pin)} | \`exec\` | |`;
    }
    const types = [pin.type, ...pin.accepts].map((type) => `\`${type}\``).join(" or ");
    const notes = [
      ...(pin.optional ? ["optional"] : []),
      ...(pin.defaultValue === undefined
        ? []
        : [`default \`${JSON.stringify(pin.defaultValue)}\``]),
    ];
    return `| ${pinLabel(id, pin)} | ${types} | ${escapeCell(notes.join(", "))} |`;
  });
  return rows.length === 0
    ? ""
    : `| ${title} | Type | Notes |\n| --- | --- | --- |\n${rows.join("\n")}\n`;
}

const JsonSchema = z.object({
  properties: z.record(z.string(), z.record(z.string(), z.json())).default({}),
});

function configTable(config: z.ZodType): string {
  const { properties } = JsonSchema.parse(z.toJSONSchema(config, { io: "input" }));
  const rows = Object.entries(properties).flatMap(([name, property]) => {
    // Kept by Hilo about another setting, never set by hand.
    if (z.object({ describes: z.string() }).safeParse(property.hint).success) {
      return [];
    }
    const { default: fallback, type, enum: values, minimum, maximum } = property;
    const kind = Array.isArray(values)
      ? values
          .map((value) => `\`${typeof value === "string" ? value : JSON.stringify(value)}\``)
          .join(", ")
      : typeof type === "string"
        ? type
        : "text";
    const range =
      typeof minimum === "number" && typeof maximum === "number" && Math.abs(maximum) < 1e15
        ? `, ${String(minimum)} to ${String(maximum)}`
        : "";
    const shown = fallback === undefined ? "required" : `\`${JSON.stringify(fallback)}\``;
    return [`| \`${name}\` | ${escapeCell(kind + range)} | ${escapeCell(shown)} |`];
  });
  return rows.length === 0
    ? ""
    : `| Setting | Value | Default |\n| --- | --- | --- |\n${rows.join("\n")}\n`;
}

function render(): string {
  const parts = [
    "# Hilo — Node Reference\n",
    "> **Generated** by `pnpm docs:nodes` from the node registry (`@hilo/nodes`). Do not edit by hand: change the node definition instead. `pnpm check` fails if this file is out of date.\n",
    "Inputs take a wire or a value typed into the block. Settings are edited in the inspector.\n",
    "## Pin types\n",
    `| Type | Carries |\n| --- | --- |\n${PIN_TYPES.map((type) => `| \`${type}\` | ${PIN_HELP[type]} |`).join("\n")}\n`,
  ];
  for (const category of NODE_CATEGORIES) {
    parts.push(`## ${category.label}\n`, `${category.description}\n`);
    for (const node of nodeRegistry.all().filter(({ category: id }) => id === category.id)) {
      const config = node.config.parse(SAMPLE_CONFIG);
      const pins = node.pins(config);
      parts.push(
        `### ${node.title}\n`,
        `\`${node.type}\`\n`,
        `${node.description}\n`,
        pinTable("Input", pins.inputs),
        pinTable("Output", pins.outputs),
        configTable(node.config),
        `**Side effects:** ${SIDE_EFFECTS[node.sideEffect]}.\n`,
        `**Example:** ${node.example}\n`,
      );
    }
  }
  return parts.filter((part) => part !== "").join("\n");
}

const content = await format(render(), { ...(await resolveConfig(TARGET)), parser: "markdown" });
if (process.argv.includes("--check")) {
  if (readFileSync(TARGET, "utf8").replaceAll("\r\n", "\n") !== content) {
    console.error("docs/NODES.md is out of date. Run `pnpm docs:nodes` and commit the result.");
    process.exit(1);
  }
} else {
  writeFileSync(TARGET, content);
}
