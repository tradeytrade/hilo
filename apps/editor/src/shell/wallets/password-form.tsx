import { Button } from "@hilo/ui";
import { useEffect, useId, useState, type ReactElement, type ReactNode } from "react";
import { judgePassword, type PasswordVerdict } from "./password-strength";

export interface PasswordFormProps {
  readonly submitLabel: string;
  /** Which password it asks for. */
  readonly label?: string;
  /** A new password: asked twice, and judged for strength. */
  readonly confirm?: boolean;
  /** Extra condition for submitting, e.g. all 24 words typed. */
  readonly canSubmit?: boolean;
  readonly onSubmit: (password: string) => Promise<void>;
  readonly children?: ReactNode;
}

/** Five steps, filled up to the zxcvbn score. Only the score is shown, never the password. */
function StrengthBar({ score }: { readonly score: number | undefined }): ReactElement {
  const filled = score === undefined ? 0 : score + 1;
  return (
    <div
      role="meter"
      aria-label="Password strength"
      aria-valuemin={0}
      aria-valuemax={4}
      aria-valuenow={score ?? 0}
      className="flex gap-1"
    >
      {[1, 2, 3, 4, 5].map((step) => (
        <span
          key={step}
          className={`h-1 flex-1 rounded-full ${step > filled ? "bg-line" : filled >= 4 ? "bg-ok" : "bg-warn"}`}
        />
      ))}
    </div>
  );
}

/** A password form that keeps the password in local state only, and clears it after use. */
export function PasswordForm({
  submitLabel,
  label = "Password",
  confirm = false,
  canSubmit = true,
  onSubmit,
  children,
}: PasswordFormProps): ReactElement {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [verdict, setVerdict] = useState<PasswordVerdict & { for: string }>();
  const id = useId();
  useEffect(() => {
    if (!confirm || password === "") {
      return undefined;
    }
    let current = true;
    void judgePassword(password).then((result) => {
      if (current) {
        setVerdict({ ...result, for: password });
      }
    });
    return () => {
      current = false;
    };
  }, [confirm, password]);
  const judged = verdict?.for === password ? verdict : undefined;
  const weak = confirm && password.length > 0 && judged !== undefined && !judged.ok;
  const mismatch = confirm && repeat.length > 0 && repeat !== password;
  const ready =
    canSubmit && password.length > 0 && (!confirm || (judged?.ok === true && repeat === password));
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!ready || busy) {
          return;
        }
        setBusy(true);
        setError(undefined);
        onSubmit(password)
          .catch((failure: unknown) => {
            setError(failure instanceof Error ? failure.message : String(failure));
          })
          .finally(() => {
            setBusy(false);
            setPassword("");
            setRepeat("");
          });
      }}
    >
      {children}
      <label htmlFor={`${id}-password`} className="block text-xs text-muted">
        {label}
      </label>
      <input
        id={`${id}-password`}
        type="password"
        autoComplete={confirm ? "new-password" : "current-password"}
        className="w-full rounded-sm border border-line bg-field px-2 py-1 text-ink"
        value={password}
        onChange={(event) => {
          setPassword(event.target.value);
        }}
      />
      {confirm && (
        <>
          <label htmlFor={`${id}-repeat`} className="block text-xs text-muted">
            Repeat the password
          </label>
          <input
            id={`${id}-repeat`}
            type="password"
            autoComplete="new-password"
            className="w-full rounded-sm border border-line bg-field px-2 py-1 text-ink"
            value={repeat}
            onChange={(event) => {
              setRepeat(event.target.value);
            }}
          />
          <StrengthBar score={password === "" ? undefined : judged?.score} />
          <p className={`text-xs ${weak ? "text-warn" : "text-muted"}`} aria-live="polite">
            {weak
              ? judged.problem
              : mismatch
                ? "The passwords do not match."
                : "It encrypts the seed on this machine. It cannot be recovered."}
          </p>
        </>
      )}
      {error !== undefined && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={!ready || busy}>
        {busy ? "Working…" : submitLabel}
      </Button>
    </form>
  );
}
