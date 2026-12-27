import type { GraphNode } from "@hilo/graph";
import { nodeRegistry } from "@hilo/nodes";
import { z } from "zod";

export interface ConfigField {
  readonly name: string;
  readonly label: string;
  readonly kind:
    "text" | "number" | "boolean" | "choice" | "wallet" | "wallets" | "lines" | "image";
  readonly choices: readonly string[];
  /** Words for a choice's value, where the value itself would not do. */
  readonly labels: Readonly<Record<string, string>>;
  /** Shown only while other settings have one of these values. */
  readonly when: Readonly<Record<string, readonly string[]>>;
}

/** The presentational hints a node keeps beside its settings (`hint()` in @hilo/nodes). */
const HintSchema = z.object({
  labels: z.record(z.string(), z.string()).default({}),
  when: z.record(z.string(), z.array(z.string())).default({}),
  control: z.enum(["image"]).optional(),
  describes: z.string().optional(),
});

const PropertiesSchema = z.object({
  properties: z.record(z.string(), z.record(z.string(), z.json())).default({}),
});

const SPECIAL: Readonly<Record<string, ConfigField["kind"]>> = {
  walletId: "wallet",
  walletIds: "wallets",
};

/** "waitForConfirmations" → "Wait for confirmations". */
export function humanize(name: string): string {
  const words = name
    .replace(/Pct$/, " %")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

interface Settings {
  readonly fields: readonly ConfigField[];
  /** Settings Hilo keeps by itself, by the setting each one describes. */
  readonly notes: ReadonlyMap<string, string>;
}

const cache = new Map<string, Settings>();

function settingsOf(type: string): Settings {
  let settings = cache.get(type);
  if (settings === undefined) {
    const definition = nodeRegistry.get(type);
    const { properties } = PropertiesSchema.parse(
      definition === undefined ? {} : z.toJSONSchema(definition.config, { io: "input" }),
    );
    const notes = new Map<string, string>();
    const fields = Object.entries(properties).flatMap(([name, property]): ConfigField[] => {
      const choices = Array.isArray(property.enum)
        ? property.enum.filter((choice) => typeof choice === "string")
        : [];
      const { labels, when, control, describes } = HintSchema.parse(property.hint ?? {});
      if (describes !== undefined) {
        notes.set(describes, name);
        return [];
      }
      const kind: ConfigField["kind"] =
        control ??
        SPECIAL[name] ??
        (choices.length > 0
          ? "choice"
          : property.type === "boolean"
            ? "boolean"
            : property.type === "array"
              ? "lines"
              : property.type === "number" || property.type === "integer"
                ? "number"
                : "text");
      const label = typeof property.title === "string" ? property.title : humanize(name);
      return [{ name, label, kind, choices, labels, when }];
    });
    settings = { fields, notes };
    cache.set(type, settings);
  }
  return settings;
}

/** The settings of a node type a person can change, read from its config schema. */
export function configFields(type: string): readonly ConfigField[] {
  return settingsOf(type).fields;
}

/** The config with one setting changed. What Hilo noted about the old value goes with it. */
export function withSetting(
  type: string,
  config: GraphNode["config"],
  name: string,
  value: GraphNode["config"][string],
): GraphNode["config"] {
  const note = settingsOf(type).notes.get(name);
  return Object.fromEntries(
    Object.entries({ ...config, [name]: value }).filter(([key]) => key !== note),
  );
}

/** The settings that matter with the current ones: e.g. a launchpad has no Decimals. */
export function visibleFields(
  type: string,
  config: Readonly<Record<string, unknown>>,
): readonly ConfigField[] {
  return configFields(type).filter(({ when }) =>
    Object.entries(when).every(([name, values]) => values.some((value) => value === config[name])),
  );
}

/** Why a config is not valid, or undefined if it is. */
export function configError(type: string, config: GraphNode["config"]): string | undefined {
  const parsed = nodeRegistry.get(type)?.config.safeParse(config);
  return parsed?.success === false
    ? parsed.error.issues.map((issue) => issue.message).join(" ")
    : undefined;
}
