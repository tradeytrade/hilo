import type { ReactElement, ReactNode } from "react";
import { hoursText } from "./rule-text";

export const FIELD = "h-8 w-full rounded-md border border-line bg-field px-2";
export const LABEL = "mb-1 block text-xs text-muted";

export function Check({
  checked,
  onChange,
  disabled = false,
  children,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
  readonly disabled?: boolean;
  readonly children: ReactNode;
}): ReactElement {
  return (
    <label className="flex items-center gap-1.5 text-xs">
      <input
        type="checkbox"
        className="accent-brand"
        checked={checked}
        disabled={disabled}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
      />
      {children}
    </label>
  );
}

/** "Any", or some of a list. */
export function AnyOf<Id extends string, All extends string>({
  legend,
  all,
  allLabel,
  value,
  options,
  onChange,
}: {
  readonly legend: string;
  readonly all: All;
  readonly allLabel: string;
  readonly value: All | readonly Id[];
  readonly options: readonly { readonly id: Id; readonly label: string }[];
  readonly onChange: (value: All | readonly Id[]) => void;
}): ReactElement {
  const chosen: readonly Id[] = typeof value === "string" ? [] : value;
  return (
    <fieldset className="space-y-1">
      <legend className={LABEL}>{legend}</legend>
      <Check
        checked={value === all}
        onChange={(checked) => {
          onChange(checked ? all : options.slice(0, 1).map(({ id }) => id));
        }}
      >
        {allLabel}
      </Check>
      {value !== all && (
        <div className="grid grid-cols-2 gap-x-3 gap-y-1 pl-5">
          {options.map(({ id, label }) => (
            <Check
              key={id}
              checked={chosen.includes(id)}
              onChange={(checked) => {
                onChange(
                  options
                    .map((option) => option.id)
                    .filter((other) => (other === id ? checked : chosen.includes(other))),
                );
              }}
            >
              {label}
            </Check>
          ))}
        </div>
      )}
    </fieldset>
  );
}

export function HoursSelect({
  value,
  most,
  onChange,
}: {
  readonly value: number;
  /** The longest that may be chosen, in hours. */
  readonly most: number;
  readonly onChange: (hours: number) => void;
}): ReactElement {
  return (
    <label className="block">
      <span className={LABEL}>For</span>
      <select
        className={FIELD}
        value={Math.min(value, most)}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
      >
        {[1, 6, 12, 24, 72, 168, 720]
          .filter((hours) => hours <= most)
          .map((hours) => (
            <option key={hours} value={hours}>
              {hoursText(hours)}
            </option>
          ))}
      </select>
    </label>
  );
}
