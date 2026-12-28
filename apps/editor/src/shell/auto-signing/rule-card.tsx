import { Button } from "@hilo/ui";
import { clsx } from "clsx";
import { useState, type ReactElement } from "react";
import { deleteRule, pauseRule, renewRule, type RuleView } from "../../runner/auto-signing-store";
import { useRunner } from "../../runner/runner-store";
import { passwordOf } from "../../runner/vault-names";
import { PasswordForm } from "../wallets/password-form";
import { HoursSelect } from "./choices";
import { capText, dollars, sentence, timeLeft } from "./rule-text";

const STATE = {
  active: { text: "On", tone: "text-ok" },
  paused: { text: "Paused", tone: "text-warn" },
  expired: { text: "Expired", tone: "text-muted" },
} as const;

export function RuleCard({
  rule,
  now,
  onEdit,
}: {
  readonly rule: RuleView;
  readonly now: number;
  readonly onEdit: () => void;
}): ReactElement {
  const wallets = useRunner((state) => state.wallets);
  const [renewing, setRenewing] = useState(false);
  const [hours, setHours] = useState(24);
  const [problem, setProblem] = useState<string>();
  const act = (action: () => Promise<void>): void => {
    setProblem(undefined);
    action().catch((error: unknown) => {
      setProblem(error instanceof Error ? error.message : String(error));
    });
  };
  return (
    <li aria-label={rule.name} className="space-y-1 rounded-md bg-panel-2 p-2.5 text-xs">
      <div className="flex items-baseline justify-between gap-2">
        <span className="truncate text-sm font-medium">{rule.name}</span>
        <span className={clsx("shrink-0", STATE[rule.state].tone)}>
          {STATE[rule.state].text}
          {rule.state === "expired" ? "" : ` · ${timeLeft(rule.expiresAt - now)} left`}
        </span>
      </div>
      <p>{sentence(rule, (id) => wallets.find((w) => w.id === id)?.label ?? "a removed wallet")}</p>
      {rule.state === "paused" && rule.reason !== undefined && (
        <p className="text-warn">{rule.reason}</p>
      )}
      {rule.changedScripts.length > 0 && (
        <p className="text-warn">
          {rule.changedScripts.map((name) => `"${name}"`).join(", ")} changed since, so this rule
          does not sign for it. Edit and save the rule to cover the new version.
        </p>
      )}
      <ul aria-label="Used" className="text-muted">
        <li>
          Signed {String(rule.signedToday)} in 24 h
          {rule.capMicroUsd === undefined
            ? ""
            : `, ${dollars(rule.microUsdToday)} of ${dollars(rule.capMicroUsd)}`}
          {rule.overrideLimits ? " · instead of your spending limits" : ""}
        </li>
        {rule.caps.map((cap) => (
          <li key={`${cap.chain}:${cap.token}`}>{capText(cap)}</li>
        ))}
      </ul>
      {problem === undefined ? null : (
        <p role="alert" className="text-danger">
          {problem}
        </p>
      )}
      {renewing ? (
        <PasswordForm
          label={passwordOf(rule.vault)}
          submitLabel="Renew"
          onSubmit={async (password) => {
            await renewRule(rule.id, hours, password);
            setRenewing(false);
          }}
        >
          <HoursSelect value={hours} most={rule.maxHours} onChange={setHours} />
        </PasswordForm>
      ) : (
        <div className="flex flex-wrap gap-2 pt-1">
          {rule.state === "active" && (
            <Button
              onClick={() => {
                act(() => pauseRule(rule.id));
              }}
            >
              Pause
            </Button>
          )}
          <Button
            onClick={() => {
              setRenewing(true);
            }}
          >
            Renew
          </Button>
          {rule.everything === undefined && <Button onClick={onEdit}>Edit</Button>}
          <Button
            variant="ghost"
            onClick={() => {
              act(() => deleteRule(rule.id));
            }}
          >
            Delete
          </Button>
        </div>
      )}
    </li>
  );
}
