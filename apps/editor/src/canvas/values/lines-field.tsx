import { clsx } from "clsx";
import { useState, type ReactElement } from "react";

export interface LinesFieldProps {
  readonly label: string;
  readonly lines: readonly string[];
  /** Called when leaving the field. Returns what is wrong, if anything. */
  readonly onCommit: (lines: string[]) => string | undefined;
}

/** Splits pasted text into items: one per line, or separated by commas or spaces. */
function splitLines(text: string): string[] {
  return text.split(/[\s,;]+/).filter((line) => line !== "");
}

/** A list of short texts such as addresses, one per line. Commits once, when left. */
export function LinesField({ label, lines, onCommit }: LinesFieldProps): ReactElement {
  const value = lines.join("\n");
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  return (
    <div className="min-w-0">
      <textarea
        aria-label={label}
        aria-invalid={error !== undefined}
        rows={Math.min(8, Math.max(3, lines.length + 1))}
        spellCheck={false}
        placeholder="One per line"
        value={draft ?? value}
        className={clsx(
          "w-full min-w-0 resize-y rounded-sm border bg-field px-1.5 py-0.5 font-mono text-xs text-ink",
          "focus-visible:outline-2 focus-visible:outline-brand",
          error === undefined ? "border-line" : "border-danger",
        )}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={() => {
          const next = draft === undefined ? value : splitLines(draft).join("\n");
          const problem = next === value ? undefined : onCommit(splitLines(next));
          setError(problem);
          if (problem === undefined) {
            setDraft(undefined);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            setDraft(undefined);
            setError(undefined);
          }
        }}
      />
      {error !== undefined && <p className="text-xs text-danger">{error}</p>}
    </div>
  );
}
