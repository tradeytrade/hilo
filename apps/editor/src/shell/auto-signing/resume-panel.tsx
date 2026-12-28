import type { VaultKind } from "@hilo/graph";
import { useState, type ReactElement } from "react";
import { resumePaused, type RuleView } from "../../runner/auto-signing-store";
import { useRunner } from "../../runner/runner-store";
import type { ScheduleView } from "../../runner/schedules-store";
import { passwordOf } from "../../runner/vault-names";
import { runPlace } from "../../run/run-place";
import { PasswordForm } from "../wallets/password-form";
import { Check } from "./choices";
import { amount, capText, dollars, timeLeft } from "./rule-text";

/** What is left of a rule or schedule, for the list a person reads before resuming. */
function ruleLine(rule: RuleView): string {
  const caps = [
    ...(rule.capMicroUsd === undefined
      ? []
      : [`${dollars(rule.microUsdToday)} of ${dollars(rule.capMicroUsd)} in 24 h`]),
    ...rule.caps.map(capText),
  ];
  return caps.join("; ");
}

function scheduleLine({ mode, network, grant }: ScheduleView): string {
  const budgets = (grant?.budgets ?? []).map((budget) => {
    const cap = { ...budget, chain: "", spentToday: "0", spentTotal: budget.spent };
    return `up to ${amount(budget.perTx, cap)} per transaction, ${amount(budget.spent, cap)} of ${amount(budget.total, cap)} used`;
  });
  return [runPlace(mode, network).short, ...budgets].join(" · ");
}

/** "Review and resume": everything paused of one vault that its password lets go on (§C4). */
export function ResumePanel({
  vault,
  rules,
  schedules,
  now,
}: {
  readonly vault: VaultKind;
  readonly rules: readonly RuleView[];
  readonly schedules: readonly ScheduleView[];
  readonly now: number;
}): ReactElement | null {
  const wallets = useRunner((state) => state.wallets);
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const items = [
    ...schedules.map((schedule) => ({
      id: schedule.id,
      kind: "schedules" as const,
      name: schedule.scriptName,
      what: `${scheduleLine(schedule)} · ${wallets.find(({ id }) => id === schedule.request.walletId)?.label ?? ""}`,
      expiresAt: schedule.grant?.expiresAt ?? now,
    })),
    ...rules.map((rule) => ({
      id: rule.id,
      kind: "rules" as const,
      name: rule.name,
      what: ruleLine(rule),
      expiresAt: rule.expiresAt,
    })),
  ];
  if (items.length === 0) {
    return null;
  }
  const chosen = (kind: "schedules" | "rules"): string[] =>
    items.filter((item) => item.kind === kind && !left.has(item.id)).map(({ id }) => id);
  return (
    <section aria-label="Review and resume" className="rounded-md border border-line p-3">
      <h4 className="mb-2 text-sm font-semibold">Review and resume</h4>
      <PasswordForm
        label={passwordOf(vault)}
        submitLabel="Resume"
        canSubmit={items.some(({ id }) => !left.has(id))}
        onSubmit={(password) =>
          resumePaused(vault, { rules: chosen("rules"), schedules: chosen("schedules") }, password)
        }
      >
        <ul className="space-y-1.5">
          {items.map(({ id, name, what, expiresAt }) => (
            <li key={id}>
              <Check
                checked={!left.has(id)}
                onChange={(checked) => {
                  setLeft((before) => {
                    const next = new Set(before);
                    if (checked) {
                      next.delete(id);
                    } else {
                      next.add(id);
                    }
                    return next;
                  });
                }}
              >
                <span>
                  <span className="font-medium">{name}</span>{" "}
                  <span className="text-muted">
                    {what === "" ? "" : `${what} · `}
                    {timeLeft(expiresAt - now)} left
                  </span>
                </span>
              </Check>
            </li>
          ))}
        </ul>
      </PasswordForm>
    </section>
  );
}
