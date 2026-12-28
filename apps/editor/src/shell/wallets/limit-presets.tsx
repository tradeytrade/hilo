import { useId, type ReactElement } from "react";
import type { LimitPreset } from "../../runner/types";
import { PRESETS, PRESET_ORDER } from "./limit-presets-text";

/** Careful, Normal or No limits: how much one click can send on mainnet, per wallet and network. */
export function LimitPresetChoice({
  value,
  onChange,
}: {
  readonly value: LimitPreset;
  readonly onChange: (preset: LimitPreset) => void;
}): ReactElement {
  const name = useId();
  return (
    <fieldset className="space-y-1">
      <legend className="mb-1 text-xs text-muted">
        Mainnet limits, for each wallet and network
      </legend>
      {PRESET_ORDER.map((preset) => (
        <label
          key={preset}
          className="flex cursor-pointer items-start gap-2 rounded-md border border-line px-2 py-1.5 has-checked:border-line-strong has-checked:bg-panel-2"
        >
          <input
            type="radio"
            name={name}
            className="mt-0.5"
            checked={value === preset}
            aria-label={PRESETS[preset].label}
            aria-describedby={`${name}-${preset}`}
            onChange={() => {
              onChange(preset);
            }}
          />
          <span className="text-xs">
            <span className="block font-semibold text-ink">{PRESETS[preset].label}</span>
            <span id={`${name}-${preset}`} className="text-muted">
              {PRESETS[preset].what}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
