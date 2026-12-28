import { requireNetwork, networkOfChain } from "@hilo/graph";
import { Button } from "@hilo/ui";
import { Switch } from "radix-ui";
import { useState, type ReactElement } from "react";
import {
  setBalanceChain,
  setMainnet,
  setMainnetLimits,
  useRunner,
} from "../../runner/runner-store";
import type { LimitPreset } from "../../runner/types";
import { showNotice, useUi } from "../../ui-store";
import { LimitPresetChoice } from "../wallets/limit-presets";
import { PRESETS } from "../wallets/limit-presets-text";
import { PasswordForm } from "../wallets/password-form";

const message = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Turns mainnet on and off, and chooses its limits. The notice shows the first time only. */
export function MainnetSettings(): ReactElement {
  const connected = useRunner((state) => state.connection.state === "connected");
  const on = useRunner(
    (state) => state.connection.state === "connected" && state.connection.mainnetEnabled,
  );
  const seen = useRunner((state) => state.mainnetNoticeSeen);
  const vault = useRunner((state) => state.mainnetKeystore?.state);
  const preset = useRunner((state) => state.mainnetLimits);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();

  const turn = (next: boolean): void => {
    setBusy(true);
    setProblem(undefined);
    setMainnet(next)
      .catch((error: unknown) => {
        setProblem(message(error));
      })
      .finally(() => {
        setBusy(false);
        setAsking(false);
      });
  };

  return (
    <section aria-label="Mainnet" className="space-y-3">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h3 className="font-semibold text-ink">Mainnet</h3>
          <p className="text-xs text-muted">
            {connected
              ? "Send real transactions, from a vault of their own."
              : "Connect to the runner first (see Wallets)."}
          </p>
        </div>
        <Switch.Root
          aria-label="Mainnet"
          checked={on}
          disabled={!connected || busy}
          onCheckedChange={(next) => {
            if (next && !seen) {
              setAsking(true);
            } else {
              turn(next);
            }
          }}
          className="h-5 w-9 shrink-0 rounded-full bg-line p-0.5 disabled:opacity-50 data-[state=checked]:bg-mainnet"
        >
          <Switch.Thumb className="block size-4 rounded-full bg-ink transition-transform data-[state=checked]:translate-x-4" />
        </Switch.Root>
      </div>
      {asking && (
        <div className="space-y-2 rounded-md border border-mainnet p-3 text-xs">
          <p>
            Mainnet moves real money, and a transaction cannot be undone. Hilo is experimental and
            comes without warranty: what you send is your responsibility.
          </p>
          <div className="flex gap-2">
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => {
                turn(true);
              }}
            >
              Turn on mainnet
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => {
                setAsking(false);
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}
      {problem !== undefined && (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      )}
      {on && <Networks />}
      {on && (vault === "none" ? <NextVault /> : <Limits key={preset} preset={preset} />)}
    </section>
  );
}

/** Which networks can be sent on now, and which still need an RPC in `.env`. */
function Networks(): ReactElement | null {
  const chains = useRunner((state) => state.chains);
  const mainnets = chains.filter(({ network }) => network === "mainnet");
  const names = (ready: boolean): string =>
    mainnets
      .filter(({ needs }) => (needs === null || needs === undefined) === ready)
      .map(({ key }) => requireNetwork(networkOfChain(key)?.key ?? "base").name)
      .join(", ");
  if (mainnets.length === 0) {
    return null;
  }
  return (
    <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-xs">
      <dt className="text-muted">Ready to send on</dt>
      <dd>{names(true) || "None yet"}</dd>
      {names(false) !== "" && (
        <>
          <dt className="text-muted">Need an RPC</dt>
          <dd>
            {names(false)}. Set each one&apos;s RPC address in <code>.env</code> (see{" "}
            <code>.env.example</code>) and restart Hilo.
          </dd>
        </>
      )}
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
