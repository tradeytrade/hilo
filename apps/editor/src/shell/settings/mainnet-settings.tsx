import { Button } from "@hilo/ui";
import { useState, type ReactElement } from "react";
import { requireNetwork, networkOfChain } from "@hilo/graph";
import { setBalanceChain, setMainnetLimits, useRunner } from "../../runner/runner-store";
import type { LimitPreset } from "../../runner/types";
import { showNotice, useUi } from "../../ui-store";
import { LimitPresetChoice } from "../wallets/limit-presets";
import { PRESETS } from "../wallets/limit-presets-text";
import { PasswordForm } from "../wallets/password-form";

/** Which mainnets are ready, and the mainnet vault's limits. */
export function MainnetSettings(): ReactElement {
  const connected = useRunner((state) => state.connection.state === "connected");
  const vault = useRunner((state) => state.mainnetKeystore?.state);
  const preset = useRunner((state) => state.mainnetLimits);
  return (
    <section aria-label="Mainnet" className="space-y-3">
      <h3 className="font-semibold text-ink">Mainnet</h3>
      {connected ? (
        <>
          <Networks />
          {vault === "none" ? <NextVault /> : <Limits key={preset} preset={preset} />}
        </>
      ) : (
        <p className="text-xs text-muted">Connect to the runner first (see Wallets).</p>
      )}
    </section>
  );
}

/** Which networks can be sent on now, and which setting each of the others needs in `.env`. */
function Networks(): ReactElement {
  const chains = useRunner((state) => state.chains);
  return (
    <dl aria-label="Networks" className="grid grid-cols-[6rem_1fr] gap-x-3 gap-y-1 text-xs">
      {chains
        .filter(({ network }) => network === "mainnet")
        .map(({ key, needs }) => (
          <div key={key} className="contents">
            <dt className="text-muted">
              {requireNetwork(networkOfChain(key)?.key ?? "base").name}
            </dt>
            <dd>{needs ?? "Ready"}</dd>
          </div>
        ))}
    </dl>
  );
}

function NextVault(): ReactElement {
  return (
    <Button
      onClick={() => {
        setBalanceChain("base");
        useUi.setState({ settings: false, inspectorTab: "wallets" });
      }}
    >
      Create your mainnet vault
    </Button>
  );
}

function Limits({ preset }: { readonly preset: LimitPreset }): ReactElement {
  const [chosen, setChosen] = useState<LimitPreset>(preset);
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <LimitPresetChoice value={chosen} onChange={setChosen} />
      {chosen !== preset && (
        <PasswordForm
          submitLabel={`Use ${PRESETS[chosen].label}`}
          onSubmit={async (password) => {
            await setMainnetLimits(chosen, password);
            showNotice(`Mainnet limits: ${PRESETS[chosen].label}.`);
          }}
        >
          <p className="text-xs text-muted">
            Enter your mainnet vault password. Limits you set for single tokens on mainnet are
            replaced.
          </p>
        </PasswordForm>
      )}
    </div>
  );
}
