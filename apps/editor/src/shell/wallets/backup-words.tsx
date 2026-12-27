import { Button } from "@hilo/ui";
import { useState, type ReactElement } from "react";
import type { VaultActions } from "../../runner/runner-store";
import { showNotice } from "../../ui-store";

/** Hands freshly revealed words, and the vault they open, to the one place that shows them. */
export type ShowWords = (words: string[], vault: VaultActions) => void;

/**
 * Shows the 24 words once, then asks for some of them back. The words exist only in this
 * component's state, which React drops when the flow ends. They cannot be copied: the clipboard
 * may keep a history or sync to the cloud.
 */
function refuseCopy(event: { preventDefault: () => void }): void {
  event.preventDefault();
  showNotice(
    "Write the words on paper. Copied words can end up in clipboard history or the cloud.",
  );
}

export function BackupWords({
  words,
  vault,
  check,
  onDone,
}: {
  words: readonly string[];
  vault: Pick<VaultActions, "kind" | "verify">;
  check: readonly number[];
  onDone: () => void;
}): ReactElement {
  const [step, setStep] = useState<"show" | "verify">("show");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [error, setError] = useState<string>();
  if (step === "show") {
    return (
      <section aria-label="Backup words" className="space-y-2">
        <p className="font-semibold text-ink">
          {vault.kind === "mainnet"
            ? "Write these 24 mainnet words on paper"
            : "Write these 24 words on paper"}
        </p>
        <p className="text-xs text-muted">
          {vault.kind === "mainnet"
            ? "They hold real money and are not your development words: keep them apart. "
            : ""}
          They restore every wallet. Anyone with them can take the funds. Hilo shows them only now,
          and again only with your password.
        </p>
        <ol
          className="grid grid-cols-2 gap-1 font-mono text-xs select-none"
          aria-label="Recovery words"
          onCopy={refuseCopy}
          onCut={refuseCopy}
          onContextMenu={(event) => {
            event.preventDefault();
          }}
        >
          {words.map((word, i) => (
            <li key={i} className="rounded-sm bg-field px-1.5 py-1 whitespace-nowrap">
              <span className="text-faint">{i + 1}.</span> {word}
            </li>
          ))}
        </ol>
        <Button
          variant="primary"
          onClick={() => {
            setStep("verify");
          }}
        >
          I wrote them down
        </Button>
      </section>
    );
  }
  return (
    <form
      aria-label="Verify backup"
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        vault
          .verify(answers)
          .then(onDone)
          .catch((failure: unknown) => {
            setError(failure instanceof Error ? failure.message : String(failure));
          });
      }}
    >
      <p className="font-semibold text-ink">Check your backup</p>
      <p className="text-xs text-muted">Type these words from what you wrote.</p>
      {check.map((position) => (
        <label key={position} className="flex items-center gap-2">
          <span className="w-16 shrink-0 whitespace-nowrap text-muted">Word {position}</span>
          <input
            aria-label={`Word ${String(position)}`}
            autoComplete="off"
            spellCheck={false}
            className="w-full rounded-sm border border-line bg-field px-2 py-1 text-ink"
            value={answers[String(position)] ?? ""}
            onChange={(event) => {
              setAnswers({ ...answers, [String(position)]: event.target.value });
            }}
          />
        </label>
      ))}
      {error !== undefined && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" variant="primary">
          Verify
        </Button>
        <Button
          onClick={() => {
            setStep("show");
          }}
        >
          Show the words again
        </Button>
      </div>
    </form>
  );
}
