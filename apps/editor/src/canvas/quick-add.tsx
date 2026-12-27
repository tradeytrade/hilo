import { itemTypeOf, type GraphNode } from "@hilo/graph";
import { nodeRegistry } from "@hilo/nodes";
import { clsx } from "clsx";
import Fuse from "fuse.js";
import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactElement } from "react";
import { checkConnection } from "../document/connections";
import { useDocStore } from "../document/doc-store";
import { createNode, pinsOf } from "../document/node-types";
import { firstScriptWallet } from "../runner/use-wallets";
import { useUi, type QuickAddRequest } from "../ui-store";
import { snap } from "./actions";
import { useFlowStore } from "./flow-store";
import { CATEGORY_MARKER, isCategory } from "./styles";
import { configFields } from "./values/config-fields";

interface Candidate {
  readonly type: string;
  readonly title: string;
  readonly category: string;
  readonly description: string;
  /** Pin of the new block that the dropped wire connects to. */
  readonly pin: string | undefined;
}

/**
 * A new block for the dropped wire. Blocks that work on any type (For Each, Make List, variables)
 * start with the type the wire carries, so they fit it.
 */
function nodeFor(type: string, request: QuickAddRequest): GraphNode {
  const node = createNode(type, request.at, firstScriptWallet());
  const { from } = request;
  const choices = configFields(type).find((field) => field.name === "type")?.choices ?? [];
  if (from === undefined || choices.length === 0) {
    return node;
  }
  const origin = useDocStore.getState().doc.nodes.find(({ id }) => id === from.pin.node);
  const pins = origin && { ...pinsOf(origin).inputs, ...pinsOf(origin).outputs };
  const carried = pins?.[from.pin.pin]?.type;
  const fitting = [carried, carried && itemTypeOf(carried)].find(
    (choice) => choice !== undefined && choices.includes(choice),
  );
  return fitting === undefined ? node : { ...node, config: { ...node.config, type: fitting } };
}

/** First pin of a new block that can take the dropped wire. */
function matchingPin(
  node: GraphNode,
  from: NonNullable<QuickAddRequest["from"]>,
): string | undefined {
  const { doc } = useDocStore.getState();
  const trial = { ...doc, nodes: [...doc.nodes, node] };
  const pins = from.side === "source" ? pinsOf(node).inputs : pinsOf(node).outputs;
  const fits = (pinId: string): boolean => {
    const there = { node: node.id, pin: pinId };
    return from.side === "source"
      ? checkConnection(trial, from.pin, there).ok
      : checkConnection(trial, there, from.pin).ok;
  };
  const ids = Object.keys(pins);
  // Exact types first: a wallet should land on a wallet pin, not on an address pin.
  const exact = ids.filter((id) => {
    const origin = doc.nodes.find((other) => other.id === from.pin.node);
    const there = origin && { ...pinsOf(origin).inputs, ...pinsOf(origin).outputs }[from.pin.pin];
    return pins[id]?.type === there?.type;
  });
  return [...exact, ...ids].find(fits);
}

function candidates(request: QuickAddRequest): Candidate[] {
  return nodeRegistry.all().flatMap((definition): Candidate[] => {
    const { type, title, category, description } = definition;
    if (type === "core.reroute") {
      return [];
    }
    if (request.from === undefined) {
      return [{ type, title, category, description, pin: undefined }];
    }
    const pin = matchingPin(nodeFor(type, request), request.from);
    return pin === undefined ? [] : [{ type, title, category, description, pin }];
  });
}

function add(candidate: Candidate, request: QuickAddRequest): void {
  const node = nodeFor(candidate.type, { ...request, at: snap(request.at) });
  const { from } = request;
  const there = candidate.pin === undefined ? undefined : { node: node.id, pin: candidate.pin };
  const { add: addElements, addConnected } = useDocStore.getState();
  if (from === undefined || there === undefined) {
    addElements({ nodes: [node] });
  } else if (from.side === "source") {
    addConnected(node, from.pin, there);
  } else {
    addConnected(node, there, from.pin);
  }
  useFlowStore.getState().select(new Set([node.id]));
}

export function QuickAdd(): ReactElement | null {
  const request = useUi((state) => state.quickAdd);
  return request === undefined ? null : (
    <QuickAddMenu key={JSON.stringify(request)} request={request} />
  );
}

const WIDTH = 300;
const HEIGHT = 340;

function QuickAddMenu({ request }: { request: QuickAddRequest }): ReactElement {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  const all = useMemo(() => candidates(request), [request]);
  const fuse = useMemo(
    () =>
      new Fuse(all, {
        keys: [
          { name: "title", weight: 3 },
          { name: "category", weight: 1 },
          { name: "description", weight: 1 },
        ],
        threshold: 0.4,
        ignoreLocation: true,
      }),
    [all],
  );
  const shown = query.trim() === "" ? all : fuse.search(query).map((result) => result.item);
  const active = shown[Math.min(index, shown.length - 1)];

  const close = (): void => {
    useUi.setState({ quickAdd: undefined });
  };
  const choose = (candidate: Candidate | undefined): void => {
    if (candidate !== undefined) {
      add(candidate, request);
      close();
    }
  };

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      if (event.target instanceof Element && box.current?.contains(event.target) !== true) {
        useUi.setState({ quickAdd: undefined });
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, []);

  useEffect(() => {
    document
      .getElementById(`${listId}-${active?.type ?? ""}`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active, listId]);

  return (
    <div
      ref={box}
      role="dialog"
      aria-label="Add block"
      className="fixed z-40 flex flex-col overflow-hidden rounded-lg border border-line-strong bg-panel shadow-window"
      style={{
        width: WIDTH,
        maxHeight: HEIGHT,
        left: Math.max(8, Math.min(request.screen.x, window.innerWidth - WIDTH - 8)),
        top: Math.max(8, Math.min(request.screen.y, window.innerHeight - HEIGHT - 8)),
      }}
    >
      <div className="flex items-center gap-2 border-b border-line px-2.5 py-2">
        <Search className="size-3.5 text-muted" aria-hidden="true" />
        <input
          // The menu exists to be typed into right away.
          autoFocus
          role="combobox"
          aria-label="Search blocks to add"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={active === undefined ? undefined : `${listId}-${active.type}`}
          value={query}
          placeholder={request.from === undefined ? "Add block…" : "Add compatible block…"}
          className="w-full bg-transparent text-ink placeholder:text-muted focus:outline-none"
          onChange={(event) => {
            setQuery(event.target.value);
            setIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              setIndex((i) => Math.min(i + 1, shown.length - 1));
            } else if (event.key === "ArrowUp") {
              setIndex((i) => Math.max(i - 1, 0));
            } else if (event.key === "Enter") {
              choose(active);
            } else if (event.key === "Escape") {
              close();
            } else {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
          }}
        />
      </div>
      <ul id={listId} role="listbox" aria-label="Blocks" className="overflow-y-auto p-1">
        {shown.map((candidate) => (
          <li
            key={candidate.type}
            id={`${listId}-${candidate.type}`}
            role="option"
            aria-selected={candidate === active}
            className={clsx(
              "flex cursor-pointer items-center gap-2 rounded-md px-2 py-1",
              candidate === active && "bg-line",
            )}
            onPointerMove={() => {
              setIndex(shown.indexOf(candidate));
            }}
            onClick={() => {
              choose(candidate);
            }}
          >
            <span
              aria-hidden="true"
              className={clsx(
                "size-2 shrink-0 rounded-[2px]",
                isCategory(candidate.category) && CATEGORY_MARKER[candidate.category],
              )}
            />
            <span className="shrink-0 font-medium">{candidate.title}</span>
            <span className="truncate text-xs text-muted">{candidate.description}</span>
          </li>
        ))}
        {shown.length === 0 && <li className="px-2 py-2 text-muted">No matching block.</li>}
      </ul>
    </div>
  );
}
