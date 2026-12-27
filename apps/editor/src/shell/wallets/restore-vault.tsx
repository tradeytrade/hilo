import { useState, type ReactElement } from "react";
import { vaultOf } from "../../runner/runner-store";
import type { VaultKind } from "@hilo/graph";
import { MAINNET_PHRASE, phraseTyped } from "./mainnet-phrase";
import { MainnetPhrase } from "./mainnet-phrase-field";
import { PasswordForm } from "./password-form";

const WORD_COUNT = 24;

/** Splits typed words on any whitespace, the way they are usually written down. */
function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .split(/\s+/u)
    .filter((word) => word !== "");
}

/**
 * Rebuilds a lost vault file from its 24 words and a new password. The words stay in this
 * component's state only, and are dropped once the runner has answered.
 */
export function RestoreVault({
  kind = "development",
  onCancel,
}: {
  readonly kind?: VaultKind;
  readonly onCancel: () => void;
}): ReactElement {
  const mainnet = kind === "mainnet";
  const [phrase, setPhrase] = useState("");
  const [text, setText] = useState("");
  const words = wordsOf(text);
  return (
    <PasswordForm
      confirm
      canSubmit={words.length === WORD_COUNT && (!mainnet || phraseTyped(phrase))}
      submitLabel="Restore vault"
      onSubmit={async (password) => {
        // On failure the words stay, so one wrong word can be fixed; on success they go.
        await vaultOf(kind).restore(words, password, mainnet ? MAINNET_PHRASE : undefined);
        setText("");
      }}
    >
      <p className="font-semibold text-ink">
        {mainnet ? "Restore from your 24 mainnet words" : "Restore from your 24 words"}
      </p>
      <p className="text-xs text-muted">
        Type the words in order, separated by spaces. They must give back your saved wallets. Then
        choose a new password.
      </p>
      <textarea
        aria-label="Recovery words"
        rows={4}
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="none"
        spellCheck={false}
        className="w-full rounded-sm border border-line bg-field px-2 py-1 font-mono text-xs text-ink"
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      <p className="text-xs text-muted" aria-live="polite">
        {String(words.length)} of {String(WORD_COUNT)} words
      </p>
      {mainnet && <MainnetPhrase value={phrase} onChange={setPhrase} />}
      <button
        type="button"
        className="text-xs text-muted underline hover:text-ink"
        onClick={onCancel}
      >
        Create a new vault instead
      </button>
    </PasswordForm>
  );
}
