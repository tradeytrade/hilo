import { Button } from "@hilo/ui";
import { findChain, networkOfChain } from "@hilo/graph";
import { ShieldAlert, TriangleAlert } from "lucide-react";
import { clsx } from "clsx";
import { Dialog } from "radix-ui";
import { useState, type ReactElement } from "react";
import { answerConfirmation, useConfirmations } from "../runner/confirm-store";
import { useRunner } from "../runner/runner-store";
import type { ConfirmationView } from "../runner/types";
import { passwordOf } from "../runner/vault-names";
import { mainnetTag } from "../run/run-place";

const FIELD = "h-8 w-full rounded-md border border-line bg-field px-2";
/** What a high slippage needs typed; the runner checks the same word. */
const ALLOW_WORD = "allow";

/** What a transaction on a mainnet is on, or undefined for everything else. */
function mainnetOf(request: ConfirmationView): string | undefined {
  const chain = request.chain === undefined ? undefined : findChain(request.chain);
  const network = chain?.network === "mainnet" ? networkOfChain(chain.key) : undefined;
  return network === undefined ? undefined : mainnetTag(network.key);
}

function same(text: string, word: string): boolean {
  return text.trim().toLowerCase() === word;
}

/**
 * The runner's questions before it signs (ADR-0019). It cannot be dismissed by a stray click or
 * Escape: only Approve or Decline answer it. Above-limit and other step-up approvals need the vault
 * password, which the runner checks; a session alone cannot approve them. A mainnet transaction
 * says so in red, and the first one of a tab needs the network's name typed (ADR-0028).
 */
export function ConfirmDialog(): ReactElement | null {
  const pending = useConfirmations((state) => state.pending);
  const request = pending[0];
  if (request === undefined) {
    return null;
  }
  // A new key per question: nothing typed for one carries over to the next.
  return <Question key={request.id} request={request} waiting={pending.length} />;
}

function Question({
  request,
  waiting,
}: {
  readonly request: ConfirmationView;
  readonly waiting: number;
}): ReactElement {
  const [password, setPassword] = useState("");
  const [network, setNetwork] = useState("");
  const [allow, setAllow] = useState("");
  // Another tab, or an earlier question of this one, may have settled it; the runner decides.
  const confirmed = useRunner((state) => state.mainnetConfirmed);
  const mainnet = mainnetOf(request);
  const typeNetwork = confirmed ? undefined : request.typeNetwork;
  const typeAllow = request.typeAllow;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  const stepUp = request.stepUp !== undefined;
  const passwordLabel = passwordOf(mainnet === undefined ? "development" : "mainnet");
  const passwordName = passwordLabel.toLowerCase();
  const ready =
    (!stepUp || password !== "") &&
    (typeNetwork === undefined || same(network, typeNetwork)) &&
    (typeAllow === undefined || same(allow, ALLOW_WORD));

  const answer = async (approve: boolean): Promise<void> => {
    setBusy(true);
    setProblem(undefined);
    try {
      await answerConfirmation(
        request,
        approve
          ? {
              approve,
              password: stepUp ? password : undefined,
              network: typeNetwork === undefined ? undefined : network,
              allow: typeAllow === undefined ? undefined : allow,
            }
          : { approve },
      );
      if (approve && request.typeNetwork !== undefined) {
        useRunner.setState({ mainnetConfirmed: true });
      }
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setPassword("");
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-chrome/70" />
        <Dialog.Content
          aria-describedby="confirm-what"
          onEscapeKeyDown={(event) => {
            event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            event.preventDefault();
          }}
          onInteractOutside={(event) => {
            event.preventDefault();
          }}
          className={clsx(
            "fixed top-1/2 left-1/2 z-50 max-h-[96vh] w-[520px] max-w-[94vw] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border bg-panel shadow-window",
            mainnet === undefined ? "border-line-strong" : "border-mainnet",
          )}
        >
          {mainnet !== undefined && (
            <p className="flex items-center gap-2 bg-mainnet px-5 py-2 text-on-fill">
              <TriangleAlert aria-hidden className="size-4 shrink-0" />
              <strong>{mainnet}</strong> Real money
            </p>
          )}
          <form
            className="p-5"
            onSubmit={(event) => {
              event.preventDefault();
              void answer(true);
            }}
          >
            <div className="mb-1 flex items-baseline justify-between gap-3">
              <Dialog.Title className="text-base font-semibold">
                {mainnet === undefined ? request.title : `Mainnet: ${request.title}`}
              </Dialog.Title>
              {waiting > 1 ? (
                <span className="shrink-0 text-xs text-muted">1 of {waiting} waiting</span>
              ) : null}
            </div>
            <p id="confirm-what" className="mb-3 text-muted">
              Check every line. Approving signs exactly what is listed here and sends it.
            </p>
            <dl
              aria-label="Transaction details"
              tabIndex={0}
              className="mb-4 max-h-[50vh] space-y-1 overflow-y-auto rounded-md bg-panel-2 p-3"
            >
              {request.lines.map(([label, value]) => (
                <div key={label} className="grid grid-cols-[9rem_1fr] gap-3">
                  <dt className="text-muted">{label}</dt>
                  <dd className="font-mono text-xs leading-5 break-all">{value}</dd>
                </div>
              ))}
            </dl>
            {typeAllow !== undefined && (
              <TypedCheck
                why={typeAllow}
                label={`Type “${ALLOW_WORD}” to accept that`}
                value={allow}
                onChange={setAllow}
              />
            )}
            {typeNetwork !== undefined && (
              <TypedCheck
                why="This is the first mainnet transaction of this tab."
                label={`Type “${typeNetwork}” to confirm the network`}
                value={network}
                onChange={setNetwork}
              />
            )}
            {stepUp ? (
              <div className="mb-4 rounded-md border border-warn/60 p-3">
                <p className="mb-2 flex items-start gap-2 text-warn">
                  <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span>
                    {request.stepUp} Enter your {passwordName} to approve it.
                  </span>
                </p>
                <label className="block">
                  <span className="mb-1 block text-muted">{passwordLabel}</span>
                  <input
                    type="password"
                    autoComplete="current-password"
                    autoFocus={typeNetwork === undefined && typeAllow === undefined}
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value);
                    }}
                    className={FIELD}
                  />
                </label>
              </div>
            ) : null}
            {problem === undefined ? null : (
              <p role="alert" className="mb-3 text-danger">
                {problem}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button
                disabled={busy}
                onClick={() => {
                  void answer(false);
                }}
              >
                Decline
              </Button>
              <Button type="submit" variant="primary" disabled={busy || !ready}>
                Approve and send
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Something to type before approving, with why. */
function TypedCheck({
  why,
  label,
  value,
  onChange,
}: {
  readonly why: string;
  readonly label: string;
  readonly value: string;
  readonly onChange: (text: string) => void;
}): ReactElement {
  return (
    <div className="mb-4 rounded-md border border-warn/60 p-3">
      <p className="mb-2 flex items-start gap-2 text-warn">
        <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
        <span>{why}</span>
      </p>
      <label className="block">
        <span className="mb-1 block text-muted">{label}</span>
        <input
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={value}
          onChange={(event) => {
            onChange(event.target.value);
          }}
          className={FIELD}
        />
      </label>
    </div>
  );
}
