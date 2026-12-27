import { clsx } from "clsx";
import { useState, type ReactElement } from "react";

export interface TextFieldProps {
  readonly label: string;
  readonly value: string;
  readonly numeric?: boolean;
  /** Called on Enter or when leaving the field. Returns what is wrong, if anything. */
  readonly onCommit: (text: string) => string | undefined;
}

/** A text input that commits once when done, so one edit is one undo step. Escape reverts. */
export function TextField({
  label,
  value,
  numeric = false,
  onCommit,
}: TextFieldProps): ReactElement {
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const commit = (): void => {
    if (draft === undefined || draft === value) {
      setDraft(undefined);
      setError(undefined);
      return;
    }
    const problem = onCommit(draft);
    setError(problem);
    if (problem === undefined) {
      setDraft(undefined);
    }
  };
  return (
    <input
      type="text"
      inputMode={numeric ? "decimal" : "text"}
      aria-label={label}
      aria-invalid={error !== undefined}
      title={error ?? label}
      value={draft ?? value}
      onChange={(event) => {
        setDraft(event.target.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          commit();
        } else if (event.key === "Escape") {
          setDraft(undefined);
          setError(undefined);
          event.currentTarget.blur();
        }
      }}
      className={clsx(
        "nodrag w-full min-w-0 rounded-sm border bg-field px-1.5 py-0.5 text-ink",
        "focus-visible:outline-2 focus-visible:outline-brand",
        error === undefined ? "border-line" : "border-danger",
        numeric && "text-right tabular-nums",
      )}
    />
  );
}
