import type { ReactElement } from "react";
import { MAINNET_PHRASE } from "./mainnet-phrase";

export function MainnetPhrase({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (text: string) => void;
}): ReactElement {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-muted">
        Type <strong className="text-ink">{MAINNET_PHRASE}</strong> to confirm
      </span>
      <input
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        className="w-full rounded-sm border border-line bg-field px-2 py-1 text-ink"
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </label>
  );
}
