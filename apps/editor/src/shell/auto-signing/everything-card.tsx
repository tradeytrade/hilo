import type { VaultKind } from "@hilo/graph";
import { Button } from "@hilo/ui";
import { useState, type ReactElement } from "react";
import { turnOnEverything } from "../../runner/auto-signing-store";
import { passwordOf } from "../../runner/vault-names";
import { PasswordForm } from "../wallets/password-form";
import { Check, FIELD, HoursSelect, LABEL } from "./choices";

/** The daily cap the runner is asked for unless it is changed or emptied (ADR-0028 §C2). */
const SUGGESTED_USD = "100";

/** Turns on the preset "Auto-approve everything" for one vault. */
export function EverythingCard({ vault }: { readonly vault: VaultKind }): ReactElement {
  const [open, setOpen] = useState(false);
  const [capUsd, setCapUsd] = useState(SUGGESTED_USD);
  const [overrideLimits, setOverrideLimits] = useState(false);
  const [hours, setHours] = useState(24);
  const mainnet = vault === "mainnet";
  return (
    <section
      aria-label="Auto-approve everything"
      className="space-y-2 rounded-md border border-line p-3"
    >
      <div className="flex items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold">Auto-approve everything</h4>
          <p className="text-xs text-muted">
            Any script, wallet and token on {mainnet ? "every mainnet" : "every test network"}.
          </p>
        </div>
        {!open && (
          <Button
            onClick={() => {
              setOpen(true);
            }}
          >
            Turn on
          </Button>
        )}
      </div>
      {open && (
        <PasswordForm
          label={passwordOf(vault)}
          submitLabel="Turn on"
          onSubmit={(password) =>
            turnOnEverything(
              {
                vault,
                overrideLimits,
                hours,
                ...(mainnet && capUsd.trim() !== "" ? { capUsd: capUsd.trim() } : {}),
              },
              password,
            )
          }
        >
          <div className="grid grid-cols-2 gap-2">
            {mainnet && (
              <label className="block">
                <span className={LABEL}>Most in 24 hours, in dollars</span>
                <input
                  inputMode="decimal"
                  placeholder="No limit"
                  className={FIELD}
                  value={capUsd}
                  onChange={(event) => {
                    setCapUsd(event.target.value);
                  }}
                />
              </label>
            )}
            <HoursSelect value={hours} most={168} onChange={setHours} />
          </div>
          <Check checked={overrideLimits} onChange={setOverrideLimits}>
            Ignore my spending limits
          </Check>
        </PasswordForm>
      )}
    </section>
  );
}
