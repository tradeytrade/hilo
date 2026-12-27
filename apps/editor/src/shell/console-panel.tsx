import { clsx } from "clsx";
import { Terminal } from "lucide-react";
import { useEffect, useRef, useState, type ReactElement } from "react";
import { useFlowStore } from "../canvas/flow-store";
import { runPlace } from "../run/run-place";
import { clearConsole, useRunStore, type ConsoleLine } from "../run/run-store";
import { useUi } from "../ui-store";

const TONE: Record<ConsoleLine["tone"], string> = {
  plain: "text-ink-soft",
  ok: "text-ok",
  info: "text-info",
  warn: "text-warn",
  error: "text-danger",
};

const MIN_HEIGHT = 60;
const MAX_HEIGHT = 480;
const STEP = 20;

function setHeight(height: number): void {
  useUi.setState({ consoleHeight: Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(height))) });
}

function timestamp({ at }: ConsoleLine): string {
  return at.toLocaleTimeString("en-GB", { hour12: false });
}

function Resizer(): ReactElement {
  const height = useUi((state) => state.consoleHeight);
  return (
    <div
      role="separator"
      aria-label="Resize console"
      aria-orientation="horizontal"
      aria-valuenow={height}
      aria-valuemin={MIN_HEIGHT}
      aria-valuemax={MAX_HEIGHT}
      tabIndex={0}
      className="absolute inset-x-0 -top-1 z-10 h-2 cursor-row-resize hover:bg-brand/40 focus-visible:bg-brand/40"
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          setHeight(window.innerHeight - event.clientY);
        }
      }}
      onKeyDown={(event) => {
        const change = { ArrowUp: STEP, ArrowDown: -STEP }[event.key];
        if (change !== undefined) {
          event.preventDefault();
          setHeight(height + change);
        }
      }}
    />
  );
}

export function ConsolePanel(): ReactElement {
  const lines = useRunStore((state) => state.lines);
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [query, setQuery] = useState("");
  const end = useRef<HTMLDivElement>(null);
  const [item, setItem] = useState<string>();
  const needle = query.trim().toLowerCase();
  const shown = lines.filter(
    (line) =>
      (item === undefined || line.item === item || line.item?.startsWith(`${item}.`) === true) &&
      (!problemsOnly || line.tone === "warn" || line.tone === "error") &&
      line.text.toLowerCase().includes(needle),
  );

  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [lines]);

  return (
    <section
      aria-label="Console"
      className="relative col-span-2 flex min-h-0 flex-col border-t border-line bg-chrome"
    >
      <Resizer />
      <div className="flex items-center gap-3 px-3 pt-1.5 text-[11px] text-muted">
        <h2 className="flex items-center gap-1.5">
          <Terminal className="size-3" aria-hidden="true" />
          Console
        </h2>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            className="accent-brand"
            checked={problemsOnly}
            onChange={(event) => {
              setProblemsOnly(event.target.checked);
            }}
          />
          Problems only
        </label>
        <input
          type="search"
          aria-label="Filter console"
          placeholder="Filter…"
          value={query}
          className="rounded-sm bg-field px-1.5 text-ink placeholder:text-muted"
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
        {item !== undefined && (
          <button
            type="button"
            title="Show every item again"
            className="rounded-sm bg-line px-1.5 text-ink"
            onClick={() => {
              setItem(undefined);
            }}
          >
            Only item {item} ×
          </button>
        )}
        <button type="button" className="hover:text-ink" onClick={clearConsole}>
          Clear
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-1 font-mono text-xs leading-relaxed">
        <ol role="log" aria-live="polite" aria-label="Console output">
          {shown.map((line) => (
            <li key={line.id}>
              <time className="text-faint" dateTime={line.at.toISOString()}>
                {timestamp(line)}
              </time>{" "}
              {line.place !== undefined && (
                <>
                  <span
                    data-place={line.place}
                    className={clsx(
                      "font-sans font-semibold",
                      runPlace(line.place, line.network).text,
                    )}
                  >
                    [{runPlace(line.place, line.network).short}]
                  </span>{" "}
                </>
              )}
              {line.item !== undefined && (
                <>
                  <button
                    type="button"
                    title={`Show only item ${line.item}`}
                    className="rounded-sm bg-field px-1 text-faint hover:text-ink"
                    onClick={() => {
                      setItem(line.item);
                    }}
                  >
                    #{line.item}
                  </button>{" "}
                </>
              )}
              {line.nodeId === undefined ? (
                <span className={TONE[line.tone]}>{line.text}</span>
              ) : (
                <button
                  type="button"
                  title="Select this block"
                  // Inline, so a long line wraps after the time instead of starting below it.
                  className={clsx(TONE[line.tone], "inline text-left hover:underline")}
                  onClick={() => {
                    useFlowStore.getState().select(new Set([line.nodeId ?? ""]));
                    useUi.setState({ inspectorTab: "properties" });
                  }}
                >
                  {line.text}
                </button>
              )}
            </li>
          ))}
        </ol>
        <div ref={end} />
      </div>
    </section>
  );
}
