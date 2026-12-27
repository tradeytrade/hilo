import { findChain, isExecPin, pinLabel, type DataPin, type GraphNode } from "@hilo/graph";
import { nodeRegistry } from "@hilo/nodes";
import type { NodeProps } from "@xyflow/react";
import { clsx } from "clsx";
import { Check, CircleAlert, LoaderCircle, TriangleAlert, X } from "lucide-react";
import { Tooltip } from "radix-ui";
import { memo, useMemo, type ReactElement, type ReactNode } from "react";
import { pinsMatch } from "../document/connections";
import { useDocStore } from "../document/doc-store";
import { useIssues } from "../document/issues";
import { effectiveConfig, pinTitle, pinsOf } from "../document/node-types";
import { useRunStore, type LoopProgress, type NodeRun } from "../run/run-store";
import { useFlowStore, type BlockNode, type WireEdge } from "./flow-store";
import { PinHandle, type PinHandleProps } from "./pin-handle";
import { CATEGORY_FILL, isCategory } from "./styles";
import { useConnectingPin, type ConnectingPin } from "./use-connecting-pin";
import { visibleFields } from "./values/config-fields";
import { describeCron } from "./values/describe-cron";
import { LiteralEditor } from "./values/literal-editor";
import { useRunner } from "../runner/runner-store";
import { useWalletLabel, useWallets } from "../runner/use-wallets";

/** Settings already visible elsewhere, or too detailed for the block. */
const HIDDEN_FIELDS = new Set([
  "waitForConfirmations",
  "deadlineSeconds",
  "timezone",
  "pollSeconds",
  "walletIds",
]);

/** Inputs that only make sense wired, because a setting covers the typed-in case. */
const WIRE_ONLY = new Set(["data.amount:value"]);

function StatusBadge({ run }: { run: NodeRun }): ReactElement {
  const label = { pending: "Pending", running: "Running", success: "Done", error: "Failed" }[
    run.status
  ];
  return (
    <span
      role="status"
      aria-label={`${label}${run.count > 1 ? `, ${String(run.count)} times` : ""}`}
      data-status={run.status}
      className={clsx(
        "flex h-4 min-w-4 items-center justify-center gap-0.5 rounded-full bg-chrome px-1 text-[10px]",
        run.status === "pending" && "text-faint",
        run.status === "running" && "text-info",
        run.status === "success" && "text-ok",
        run.status === "error" && "text-danger",
      )}
    >
      {run.status === "pending" && <span className="size-1.5 rounded-full border border-current" />}
      {run.status === "running" && (
        <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
      )}
      {run.status === "success" && <Check className="size-3" aria-hidden="true" />}
      {run.status === "error" && <X className="size-3" aria-hidden="true" />}
      {run.count > 1 && <span>{run.count}</span>}
    </span>
  );
}

function IssueBadge({ nodeId }: { nodeId: string }): ReactElement | null {
  const issues = useIssues((state) => state.byNode.get(nodeId));
  if (issues === undefined) {
    return null;
  }
  const isError = issues.some((issue) => issue.severity === "error");
  const text = issues.map((issue) => issue.message).join("\n");
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label={`${isError ? "Error" : "Warning"}: ${text}`}
          data-issue={isError ? "error" : "warning"}
          className={clsx(
            "nodrag absolute -top-2 -right-2 z-10 grid size-5 place-items-center rounded-full border-2 border-canvas",
            isError ? "bg-cat-safety-fill text-on-fill" : "bg-cat-flow-fill text-on-fill",
          )}
        >
          {isError ? (
            <CircleAlert className="size-3" aria-hidden="true" />
          ) : (
            <TriangleAlert className="size-3" aria-hidden="true" />
          )}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="top"
          sideOffset={6}
          className="z-50 max-w-72 rounded-md border border-line bg-chrome px-2.5 py-1.5 text-xs whitespace-pre-line text-ink shadow-node"
        >
          {text}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

const wiredCache = new WeakMap<readonly WireEdge[], ReadonlyMap<string, string>>();

/** Wired pins of every block, computed once per set of wires rather than once per block. */
function wiredPins(edges: readonly WireEdge[]): ReadonlyMap<string, string> {
  let wired = wiredCache.get(edges);
  if (wired === undefined) {
    const lists = new Map<string, string[]>();
    const push = (id: string, pin: string): void => {
      const list = lists.get(id);
      if (list === undefined) {
        lists.set(id, [pin]);
      } else {
        list.push(pin);
      }
    };
    for (const edge of edges) {
      push(edge.source, `o:${edge.sourceHandle ?? ""}`);
      push(edge.target, `i:${edge.targetHandle ?? ""}`);
    }
    wired = new Map([...lists].map(([id, list]) => [id, list.sort().join("\n")]));
    wiredCache.set(edges, wired);
  }
  return wired;
}

/** As text, so that unrelated edits do not re-render the block. */
function useWiredPins(nodeId: string): ReadonlySet<string> {
  const key = useFlowStore((state) => wiredPins(state.edges).get(nodeId) ?? "");
  return useMemo(() => new Set(key.split("\n")), [key]);
}

function targetState(
  node: GraphNode,
  pinId: string,
  side: "input" | "output",
  from: ConnectingPin | undefined,
): PinHandleProps["target"] {
  if (from === undefined || (from.node === node.id && from.pin === pinId)) {
    return "none";
  }
  const wants = from.side === "source" ? "input" : "output";
  const pins = pinsOf(node);
  const here = side === "input" ? pins.inputs[pinId] : pins.outputs[pinId];
  const origin = useDocStore.getState().doc.nodes.find((other) => other.id === from.node);
  const there =
    origin &&
    (from.side === "source" ? pinsOf(origin).outputs[from.pin] : pinsOf(origin).inputs[from.pin]);
  if (side !== wants || node.id === from.node || here === undefined || there === undefined) {
    return "dimmed";
  }
  const match = side === "input" ? pinsMatch(there, here) : pinsMatch(here, there);
  return match === "incompatible" ? "dimmed" : "match";
}

/** "3 of 10, 1 failed", with a bar. */
function LoopProgressBar({ progress }: { progress: LoopProgress }): ReactElement {
  const { total, succeeded, failed } = progress;
  const share = (count: number): string => `${String((100 * count) / total)}%`;
  return (
    <div className="mx-2 mb-1 text-[10px] text-muted">
      <p data-progress={`${String(succeeded)}/${String(failed)}/${String(total)}`}>
        {succeeded + failed} of {total}
        {failed > 0 && <span className="text-danger">, {failed} failed</span>}
      </p>
      <div aria-hidden="true" className="flex h-1 overflow-hidden rounded-full bg-field">
        <span className="bg-ok" style={{ width: share(succeeded) }} />
        <span className="bg-danger" style={{ width: share(failed) }} />
      </div>
    </div>
  );
}

function Row({ right = false, children }: { right?: boolean; children: ReactNode }): ReactElement {
  return (
    <div
      className={clsx(
        "hilo-row relative flex flex-wrap min-h-[22px] items-center gap-x-2 px-3 text-xs text-ink-soft",
        right && "justify-end",
      )}
    >
      {children}
    </div>
  );
}

function ConfigRow({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div className="mx-2 my-0.5 flex justify-between gap-2 rounded-sm bg-field px-2 py-0.5 text-xs">
      <span className="text-muted">{label}</span>
      <b className="max-w-[60%] shrink-0 truncate font-medium text-ink">{value}</b>
    </div>
  );
}

function useConfigRows(node: GraphNode): { label: string; value: string }[] {
  const wallets = useWallets();
  const labelOf = useWalletLabel();
  const connected = useRunner((state) => state.connection.state === "connected");
  const config = effectiveConfig(node);
  return visibleFields(node.type, config).flatMap((field) => {
    const value = config[field.name];
    if (value === undefined || value === null || HIDDEN_FIELDS.has(field.name)) {
      return [];
    }
    if (field.kind === "wallet") {
      const wallet = wallets.find(({ id }) => id === value);
      if (value === "") {
        return [{ label: field.label.replace(" id", ""), value: "Not set" }];
      }
      return [
        {
          label: field.label.replace(" id", ""),
          // Never the raw id: offline the runner's wallets are not known, only that one is set.
          value:
            wallet === undefined
              ? connected
                ? "Unknown wallet"
                : "Runner wallet (offline)"
              : labelOf(wallet),
        },
      ];
    }
    if (field.kind === "image") {
      return [{ label: field.label, value: value === "" ? "None" : "Chosen" }];
    }
    if (field.kind === "choice" && typeof value === "string") {
      return [{ label: field.label, value: field.labels[value] ?? value }];
    }
    if (field.name === "cron" && typeof value === "string") {
      return [{ label: "Every", value: describeCron(value) }];
    }
    if (node.type === "data.chain" && typeof value === "string") {
      return [{ label: field.label, value: findChain(value)?.name ?? value }];
    }
    if (field.name === "treatAdminControlsAsBlocking") {
      return [{ label: "Admin controls", value: value === true ? "Block" : "Warn" }];
    }
    if (typeof value === "boolean") {
      return [{ label: field.label, value: value ? "Yes" : "No" }];
    }
    if (value === "") {
      return [{ label: field.label, value: "Not set" }];
    }
    if (Array.isArray(value)) {
      return [{ label: field.label, value: value.length === 0 ? "None" : String(value.length) }];
    }
    const text = typeof value === "object" ? JSON.stringify(value) : String(value);
    const short = /^(0x[0-9a-fA-F]{40}|[1-9A-HJ-NP-Za-km-z]{32,44})$/.test(text)
      ? `${text.slice(0, 6)}…${text.slice(-4)}`
      : text;
    return [{ label: field.label, value: short }];
  });
}

function InputRow({
  node,
  pinId,
  pin,
  wired,
}: {
  node: GraphNode;
  pinId: string;
  pin: DataPin;
  wired: boolean;
}): ReactElement {
  const setLiteral = useDocStore((state) => state.setLiteral);
  const label = pinLabel(pinId, pin);
  return (
    <>
      <span className="shrink-0">{label}</span>
      {!wired && !WIRE_ONLY.has(`${node.type}:${pinId}`) && (
        <div className={clsx("min-w-0 flex-1", pin.type === "amount" && "basis-full")}>
          <LiteralEditor
            label={label}
            pin={pin}
            value={node.literals[pinId]}
            onChange={(value) => {
              setLiteral(node.id, pinId, value);
            }}
          />
        </div>
      )}
    </>
  );
}

function Block({ id, data: { node }, selected }: NodeProps<BlockNode>): ReactElement {
  const definition = nodeRegistry.get(node.type);
  const pins = pinsOf(node);
  const wired = useWiredPins(id);
  const from = useConnectingPin();
  const run = useRunStore((state) => state.nodes.get(id));
  const rows = useConfigRows(node);
  const category = definition?.category ?? "";
  return (
    <div
      data-node-type={node.type}
      data-run={run?.status ?? "none"}
      className={clsx(
        "hilo-block relative w-[200px] rounded-[7px] bg-node pb-1.5 shadow-node",
        selected && "outline-2 outline-offset-1 outline-ink",
        run?.status === "running" && "hilo-running",
        run?.status === "error" && "ring-2 ring-danger",
      )}
    >
      <IssueBadge nodeId={id} />
      <div
        className={clsx(
          "mb-1 flex items-center justify-between rounded-t-[7px] px-2.5 py-1 text-[12.5px] font-semibold text-on-fill",
          isCategory(category) ? CATEGORY_FILL[category] : "bg-cat-output-fill",
        )}
      >
        <span className="truncate">{definition?.title ?? node.type}</span>
        {run !== undefined && <StatusBadge run={run} />}
      </div>
      {run?.progress !== undefined && <LoopProgressBar progress={run.progress} />}
      {Object.entries(pins.inputs).map(([pinId, pin]) => (
        <Row key={pinId}>
          <PinHandle
            pinId={pinId}
            pin={pin}
            label={pinTitle(pinId, pin, "input")}
            side="input"
            wired={wired.has(`i:${pinId}`)}
            target={targetState(node, pinId, "input", from)}
          />
          {isExecPin(pin) ? (
            <span>{pinTitle(pinId, pin, "input")}</span>
          ) : (
            <InputRow node={node} pinId={pinId} pin={pin} wired={wired.has(`i:${pinId}`)} />
          )}
        </Row>
      ))}
      {rows.map((row) => (
        <ConfigRow key={row.label} {...row} />
      ))}
      {Object.entries(pins.outputs).map(([pinId, pin]) => (
        <Row key={pinId} right>
          <span>{pinTitle(pinId, pin, "output")}</span>
          <PinHandle
            pinId={pinId}
            pin={pin}
            label={pinTitle(pinId, pin, "output")}
            side="output"
            wired={wired.has(`o:${pinId}`)}
            target={targetState(node, pinId, "output", from)}
          />
        </Row>
      ))}
    </div>
  );
}

export const BlockNodeView = memo(
  Block,
  (a, b) => a.data === b.data && a.selected === b.selected && a.id === b.id,
);
