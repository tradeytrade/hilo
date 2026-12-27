import type { StepValues } from "@hilo/engine";
import {
  decodeValue,
  formatAmount,
  isExecPin,
  listItems,
  pinLabel,
  type GraphNode,
  type PinMap,
  type TypedJson,
  type TypedValue,
} from "@hilo/graph";
import { nodeRegistry } from "@hilo/nodes";
import type { ReactElement, ReactNode } from "react";
import { useFlowStore } from "../canvas/flow-store";
import {
  configError,
  visibleFields,
  withSetting,
  humanize,
  type ConfigField,
} from "../canvas/values/config-fields";
import { LiteralEditor } from "../canvas/values/literal-editor";
import { ImageField } from "../canvas/values/image-field";
import { LinesField } from "../canvas/values/lines-field";
import { TextField } from "../canvas/values/text-field";
import { useDocStore, type Json } from "../document/doc-store";
import { useIssues } from "../document/issues";
import { restoreWallet } from "../runner/wallet-removal";
import { showNotice } from "../ui-store";
import { effectiveConfig, pinTitle, pinsOf } from "../document/node-types";
import { useRunStore } from "../run/run-store";
import { EmptyState } from "./empty-state";
import { useScriptWallets, useWalletLabel, useWalletNames } from "../runner/use-wallets";
import { CronEditor } from "./schedule/cron-editor";

/** One click from a block that names a removed wallet to that wallet being back (ADR-0025). */
function RestoreWallet({ id }: { readonly id: string }): ReactElement {
  return (
    <button
      type="button"
      className="ml-1 text-ink underline hover:text-brand"
      onClick={() => {
        restoreWallet(id).catch((error: unknown) => {
          showNotice(error instanceof Error ? error.message : String(error));
        });
      }}
    >
      Restore wallet
    </button>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }): ReactElement {
  return (
    <div className="grid grid-cols-[92px_minmax(0,1fr)] items-center gap-2 py-1">
      <span className="text-muted">{label}</span>
      {children}
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section aria-label={title} className="mt-3">
      <h3 className="mb-1 text-xs font-semibold text-muted">{title}</h3>
      {children}
    </section>
  );
}

const SELECT = "w-full rounded-sm border border-line bg-field px-1 py-0.5 text-ink";

function ConfigControl({ node, field }: { node: GraphNode; field: ConfigField }): ReactElement {
  const setConfig = useDocStore((state) => state.setConfig);
  const wallets = useScriptWallets();
  const labelOf = useWalletLabel();
  const nameOf = useWalletNames();
  const value = effectiveConfig(node)[field.name];
  /** Saves the setting if the whole config stays valid. Returns the problem otherwise. */
  const commit = (next: Json): string | undefined => {
    const config = withSetting(node.type, node.config, field.name, next);
    const problem = configError(node.type, config);
    if (problem === undefined) {
      setConfig(node.id, config);
    }
    return problem;
  };
  switch (field.kind) {
    case "boolean":
      return (
        <input
          type="checkbox"
          aria-label={field.label}
          className="accent-brand justify-self-start"
          checked={value === true}
          onChange={(event) => {
            commit(event.target.checked);
          }}
        />
      );
    case "choice":
    case "wallet": {
      const options =
        field.kind === "wallet"
          ? wallets.map((wallet) => ({ value: wallet.id, label: labelOf(wallet) }))
          : field.choices.map((choice) => ({
              value: choice,
              label: field.labels[choice] ?? choice,
            }));
      const current = typeof value === "string" ? value : "";
      // Without its own entry the list would show its first wallet as if it were the chosen one.
      const missing =
        field.kind === "wallet" && !options.some((option) => option.value === current);
      return (
        <select
          aria-label={field.label}
          className={SELECT}
          value={current}
          onChange={(event) => {
            commit(event.target.value);
          }}
        >
          {missing && (
            <option value={current} disabled>
              {current === "" ? "Choose a wallet" : nameOf(current)}
            </option>
          )}
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    }
    case "wallets": {
      const chosen = Array.isArray(value) ? value.map(String) : [];
      // Chosen ones that cannot be picked here are listed too, or they could never be unticked.
      const others = chosen
        .filter((id) => !wallets.some((wallet) => wallet.id === id))
        .map((id) => ({ id }));
      return (
        <div>
          {[...wallets, ...others].map(({ id }) => (
            <label key={id} className="flex items-center gap-1.5">
              <input
                type="checkbox"
                className="accent-brand"
                checked={chosen.includes(id)}
                onChange={(event) => {
                  commit(
                    event.target.checked ? [...chosen, id] : chosen.filter((other) => other !== id),
                  );
                }}
              />
              {nameOf(id)}
            </label>
          ))}
        </div>
      );
    }
    case "image":
      return (
        <ImageField
          label={field.label}
          image={typeof value === "string" ? value : ""}
          onCommit={commit}
        />
      );
    case "lines":
      return (
        <LinesField
          label={field.label}
          lines={Array.isArray(value) ? value.map(String) : []}
          onCommit={commit}
        />
      );
    case "number":
    case "text":
      return (
        <TextField
          label={field.label}
          value={typeof value === "string" || typeof value === "number" ? String(value) : ""}
          numeric={field.kind === "number"}
          onCommit={(text) =>
            commit(field.kind === "number" ? Number(text.replace(",", ".")) : text)
          }
        />
      );
  }
}

/** The Schedule block's cron, edited in words. */
function ScheduleCron({ node }: { node: GraphNode }): ReactElement {
  const setConfig = useDocStore((state) => state.setConfig);
  const config = effectiveConfig(node);
  const cron = typeof config.cron === "string" ? config.cron : "";
  const timezone = typeof config.timezone === "string" ? config.timezone : "UTC";
  return (
    <div className="py-1">
      <CronEditor
        cron={cron}
        timezone={timezone}
        onCommit={(next) => {
          const updated = { ...node.config, cron: next };
          const problem = configError(node.type, updated);
          if (problem === undefined) {
            setConfig(node.id, updated);
          }
          return problem;
        }}
      />
    </div>
  );
}

function showValue({ type, value }: TypedJson): string {
  const decoded = decodeValue(type, value);
  if (!decoded.ok) {
    return JSON.stringify(value);
  }
  return showTyped(decoded.typed);
}

function showTyped(typed: TypedValue): string {
  const items = listItems(typed);
  if (items !== undefined) {
    return items.length === 0
      ? "Empty list"
      : `${String(items.length)}: ${items.map(showTyped).join(", ")}`;
  }
  switch (typed.type) {
    case "amount":
      return formatAmount(typed.value);
    case "wallet":
      return typed.value.label;
    case "chain":
      return typed.value.key;
    case "token":
      return typed.value.symbol;
    case "txHash":
      return typed.value.hash;
    case "address":
    case "boolean":
    case "number":
    case "string":
      return String(typed.value);
    default:
      return "";
  }
}

function Values({
  title,
  values,
  pins,
}: {
  title: string;
  values: StepValues | undefined;
  pins: PinMap;
}): ReactElement | null {
  const entries = Object.entries(values ?? {});
  const labelOf = (name: string): string => {
    const pin = pins[name];
    return pin === undefined ? humanize(name) : pinTitle(name, pin, "input");
  };
  return entries.length === 0 ? null : (
    <Section title={title}>
      <dl className="space-y-1">
        {entries.map(([name, typed]) => (
          <div key={name} className="flex justify-between gap-3">
            <dt className="shrink-0 text-muted">{labelOf(name)}</dt>
            <dd className="truncate font-mono text-xs" title={showValue(typed)}>
              {showValue(typed)}
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function NodeProperties({ node }: { node: GraphNode }): ReactElement {
  const definition = nodeRegistry.get(node.type);
  const setLiteral = useDocStore((state) => state.setLiteral);
  const wired = useDocStore((state) =>
    state.doc.edges
      .filter((edge) => edge.to.node === node.id)
      .map((edge) => edge.to.pin)
      .join("\n"),
  ).split("\n");
  const issues = useIssues((state) => state.byNode.get(node.id));
  const run = useRunStore((state) => state.nodes.get(node.id));
  const pins = pinsOf(node);
  const inputs = Object.entries(pins.inputs);
  const fields = visibleFields(node.type, effectiveConfig(node));
  return (
    <>
      <h2 className="font-semibold">{definition?.title ?? node.type}</h2>
      <p className="text-xs text-muted">{definition?.description}</p>
      {issues?.map((issue) => (
        <p
          key={issue.message}
          className={`mt-2 text-xs ${issue.severity === "error" ? "text-danger" : "text-warn"}`}
        >
          {issue.message}
          {issue.code === "archived-wallet" && issue.walletId !== undefined && (
            <RestoreWallet id={issue.walletId} />
          )}
        </p>
      ))}
      {fields.length > 0 && (
        <Section title="Settings">
          {fields.map((field) =>
            node.type === "trigger.schedule" && field.name === "cron" ? (
              <ScheduleCron key={field.name} node={node} />
            ) : (
              <Field key={field.name} label={field.label}>
                <ConfigControl node={node} field={field} />
              </Field>
            ),
          )}
        </Section>
      )}
      {inputs.some(([, pin]) => !isExecPin(pin)) && (
        <Section title="Inputs">
          {inputs.map(([pinId, pin]) =>
            isExecPin(pin) ? null : (
              <Field key={pinId} label={pinLabel(pinId, pin)}>
                {wired.includes(pinId) ? (
                  <span className="text-muted">Connected</span>
                ) : (
                  <LiteralEditor
                    label={pinLabel(pinId, pin)}
                    pin={pin}
                    value={node.literals[pinId]}
                    onChange={(value) => {
                      setLiteral(node.id, pinId, value);
                    }}
                  />
                )}
              </Field>
            ),
          )}
        </Section>
      )}
      {run?.error !== undefined && (
        <Section title="Last run">
          <p className="text-danger">{run.error}</p>
        </Section>
      )}
      <Values title="Last inputs" values={run?.inputs} pins={pins.inputs} />
      <Values title="Last outputs" values={run?.outputs} pins={pins.outputs} />
    </>
  );
}

export function PropertiesTab(): ReactElement {
  const selected = useFlowStore((state) =>
    state.nodes
      .filter((node) => node.selected === true)
      .map(({ id }) => id)
      .join("\n"),
  );
  const ids = selected === "" ? [] : selected.split("\n");
  const node = useDocStore((state) =>
    ids.length === 1 ? state.doc.nodes.find(({ id }) => id === ids[0]) : undefined,
  );
  if (node !== undefined) {
    return <NodeProperties key={node.id} node={node} />;
  }
  return ids.length > 1 ? (
    <EmptyState title={`${String(ids.length)} blocks selected`}>
      Select a single block to edit its settings.
    </EmptyState>
  ) : (
    <EmptyState title="Nothing selected">
      Select a block on the canvas to edit its settings here.
    </EmptyState>
  );
}
