import { VAULT_KINDS, vaultOfNetwork, type VaultKind } from "@hilo/graph";
import { Button } from "@hilo/ui";
import { ToggleGroup } from "radix-ui";
import { useEffect, useState, type ReactElement } from "react";
import {
  loadRules,
  pauseAll,
  useAutoSigning,
  type RuleView,
} from "../../runner/auto-signing-store";
import { useRunner } from "../../runner/runner-store";
import { useSchedules } from "../../runner/schedules-store";
import { useUi } from "../../ui-store";
import { useNow } from "./use-now";
import { EverythingCard } from "./everything-card";
import { ResumePanel } from "./resume-panel";
import { RuleCard } from "./rule-card";
import { RuleForm } from "./rule-form";
import { VAULT_TEXT, timeLeft } from "./rule-text";

/** Settings → Auto-signing: what the runner may sign without asking (ADR-0028 §C6). */
export function AutoSigningPage(): ReactElement {
  const connected = useRunner((state) => state.connection.state === "connected");
  const mainnetState = useRunner((state) => state.mainnetKeystore?.state ?? "none");
  const testState = useRunner((state) => state.keystore?.state ?? "none");
  const allRules = useAutoSigning((state) => state.rules);
  const allSchedules = useSchedules((state) => state.schedules);
  const mode = useUi((state) => state.mode);
  const [vault, setVault] = useState<VaultKind>(mode === "mainnet" ? "mainnet" : "development");
  const [form, setForm] = useState<{ readonly editing: RuleView | undefined }>();
  const now = useNow();
  useEffect(() => {
    // Whether a pinned script changed is only known when the rules are read.
    if (connected) {
      void loadRules().catch(() => undefined);
    }
  }, [connected]);
  if (!connected) {
    return <p className="text-xs text-muted">Connect to the runner first (see Wallets).</p>;
  }
  const rules = allRules.filter((rule) => rule.vault === vault);
  const schedules = allSchedules.filter((schedule) => vaultOfNetwork(schedule.mode) === vault);
  const active =
    allRules.some(({ state }) => state === "active") ||
    allSchedules.some(({ state }) => state === "active");
  const noVault = (vault === "mainnet" ? mainnetState : testState) === "none";
  if (form !== undefined) {
    return (
      <RuleForm
        vault={vault}
        editing={form.editing}
        onDone={() => {
          setForm(undefined);
        }}
      />
    );
  }
  return (
    <section aria-label="Auto-signing" className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <ToggleGroup.Root
          type="single"
          value={vault}
          aria-label="Where"
          className="flex rounded-md bg-panel-2 p-0.5 text-xs"
          onValueChange={(value) => {
            const chosen = VAULT_KINDS.find((kind) => kind === value);
            if (chosen !== undefined) {
              setVault(chosen);
            }
          }}
        >
          {VAULT_KINDS.map((kind) => (
            <ToggleGroup.Item
              key={kind}
              value={kind}
              className={`rounded-[5px] px-2 py-1 text-muted hover:text-ink ${kind === "mainnet" ? "data-[state=on]:bg-mainnet data-[state=on]:text-on-fill" : "data-[state=on]:bg-line data-[state=on]:text-ink"}`}
            >
              {VAULT_TEXT[kind]}
            </ToggleGroup.Item>
          ))}
        </ToggleGroup.Root>
        <Button
          disabled={!active}
          onClick={() => {
            void pauseAll();
          }}
        >
          Pause all
        </Button>
      </div>
      {noVault ? (
        <p className="text-xs text-muted">
          Create the {vault === "mainnet" ? "mainnet " : ""}vault first (see Wallets).
        </p>
      ) : (
        <>
          <ResumePanel
            vault={vault}
            now={now}
            rules={rules.filter(({ state }) => state === "paused")}
            schedules={schedules.filter(({ resumable }) => resumable)}
          />
          <ul aria-label="Rules" className="space-y-2">
            {rules.map((rule) => (
              <RuleCard
                key={rule.id}
                rule={rule}
                now={now}
                onEdit={() => {
                  setForm({ editing: rule });
                }}
              />
            ))}
          </ul>
          <Button
            variant="primary"
            onClick={() => {
              setForm({ editing: undefined });
            }}
          >
            New rule
          </Button>
          {!rules.some(({ everything }) => everything === true) && (
            <EverythingCard key={vault} vault={vault} />
          )}
          {schedules.length > 0 && (
            <section aria-label="From schedules">
              <h4 className="mb-1 text-xs font-semibold tracking-wide text-muted uppercase">
                From schedules
              </h4>
              <ul className="space-y-1 text-xs">
                {schedules.map(({ id, scriptName, state, grant }) => (
                  <li key={id} className="flex justify-between gap-2">
                    <span className="truncate">{scriptName}</span>
                    <span className={state === "active" ? "text-ok" : "text-warn"}>
                      {state === "active" ? "On" : "Paused"}
                      {grant === undefined ? "" : ` · ${timeLeft(grant.expiresAt - now)} left`}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </section>
  );
}
