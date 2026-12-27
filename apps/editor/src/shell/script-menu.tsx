import { TEMPLATES, weeklyDca, type Template } from "@hilo/nodes";
import {
  DEFAULT_NETWORK,
  exchangeOn,
  requireNetwork,
  versionOf,
  type NetworkKey,
} from "@hilo/graph";
import { Button } from "@hilo/ui";
import { Menu } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { useRef, type ReactElement } from "react";
import { useDocStore } from "../document/doc-store";
import {
  exportScript,
  importScript,
  newScript,
  openCopy,
  openScript,
  useSession,
} from "../persistence/script-session";
import { scriptNetwork } from "../networks/script-network";
import { useModeWallets } from "../runner/use-wallets";
import { placeName } from "./modes";
import { useUi, showNotice } from "../ui-store";

const ITEM =
  "cursor-pointer rounded-md px-2 py-1 outline-none data-[highlighted]:bg-line data-[disabled]:text-muted";

function download(): void {
  const { fileName, text } = exportScript();
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

export function ScriptMenu(): ReactElement {
  const scripts = useSession((state) => state.scripts);
  const wallets = useModeWallets();
  const mode = useUi((state) => state.mode);
  const network = useDocStore((state) => scriptNetwork(state.doc));
  /** Templates are for the script's network, or for their family's first one if it is not theirs. */
  const networkOf = (template: Template): NetworkKey =>
    requireNetwork(network).family === template.family ? network : DEFAULT_NETWORK[template.family];
  /** Why a template is of no use in this mode: it swaps, and there is nothing to swap on. */
  const problemWith = (template: Template): string | undefined => {
    const on = networkOf(template);
    const chain = mode === "simulation" ? undefined : versionOf(on, mode);
    return template.swaps && chain !== undefined && exchangeOn(chain) === undefined
      ? `It swaps, and Hilo has no exchange on ${placeName(mode, on)}.`
      : undefined;
  };
  /** A template with the first wallet of its family as Main and the second (or the first) as Savings. */
  const fromTemplate = (template: Template): void => {
    const [main, savings = main] = wallets.filter(
      (wallet) => (wallet.family ?? "evm") === template.family,
    );
    if (main === undefined || savings === undefined) {
      showNotice(
        template.family === "solana"
          ? "Create a Solana wallet first: in the Wallets tab, choose a Solana network."
          : "Create a wallet first (Wallets tab): templates use your wallets.",
      );
      return;
    }
    void openCopy(template.build({ main, savings }, "scr_template", networkOf(template)));
  };
  const current = useDocStore((state) => state.doc.id);
  const file = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={file}
        type="file"
        accept=".json,application/json"
        aria-label="Import script file"
        className="hidden"
        onChange={(event) => {
          const [chosen] = event.target.files ?? [];
          event.target.value = "";
          void chosen?.text().then(async (text) => {
            const [problem] = await importScript(text);
            if (problem !== undefined) {
              showNotice(`Could not import ${chosen.name}. ${problem}`);
            }
          });
        }}
      />
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <Button variant="ghost" className="px-2" aria-label="Script menu" title="Scripts">
            <Menu className="size-4" aria-hidden="true" />
          </Button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="start"
            sideOffset={4}
            className="z-50 max-h-[calc(100vh-64px)] min-w-56 overflow-y-auto rounded-lg border border-line-strong bg-panel p-1 text-[13px] text-ink shadow-window"
          >
            <DropdownMenu.Item className={ITEM} onSelect={() => void newScript()}>
              New script
            </DropdownMenu.Item>
            <DropdownMenu.Item className={ITEM} onSelect={() => void openCopy(weeklyDca)}>
              Example: Weekly investment
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 h-px bg-line" />
            <DropdownMenu.Label className="px-2 py-1 text-xs text-muted">
              New from a template
            </DropdownMenu.Label>
            {TEMPLATES.map((template) => (
              <DropdownMenu.Item
                key={template.id}
                className={ITEM}
                disabled={problemWith(template) !== undefined}
                onSelect={() => {
                  fromTemplate(template);
                }}
              >
                <span className="block">{template.name}</span>
                <span className="block max-w-72 text-xs text-muted">
                  {problemWith(template) ?? template.describe(networkOf(template))}
                </span>
              </DropdownMenu.Item>
            ))}
            <DropdownMenu.Separator className="my-1 h-px bg-line" />
            <DropdownMenu.Item className={ITEM} onSelect={() => file.current?.click()}>
              Import JSON…
            </DropdownMenu.Item>
            <DropdownMenu.Item className={ITEM} onSelect={download}>
              Export JSON
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={ITEM}
              onSelect={() => {
                useUi.setState({ cheatsheet: true });
              }}
            >
              Keyboard shortcuts
            </DropdownMenu.Item>
            <DropdownMenu.Separator className="my-1 h-px bg-line" />
            <DropdownMenu.Label className="px-2 py-1 text-xs text-muted">
              Saved scripts
            </DropdownMenu.Label>
            {scripts.map((script) => (
              <DropdownMenu.Item
                key={script.id}
                disabled={script.id === current}
                className={ITEM}
                onSelect={() => void openScript(script.id)}
              >
                {script.name}
                {script.id === current ? " (open)" : ""}
              </DropdownMenu.Item>
            ))}
            {scripts.length === 0 && (
              <p className="px-2 py-1 text-xs text-muted">Nothing saved yet.</p>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </>
  );
}
