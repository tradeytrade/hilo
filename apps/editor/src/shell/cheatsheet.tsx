import { Dialog } from "radix-ui";
import type { ReactElement } from "react";
import { SHORTCUTS } from "../hotkeys";
import { useUi } from "../ui-store";

export function Cheatsheet(): ReactElement {
  const open = useUi((state) => state.cheatsheet);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        useUi.setState({ cheatsheet: next });
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-chrome/70" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 w-[480px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 rounded-lg border border-line-strong bg-panel p-5 shadow-window"
        >
          <Dialog.Title className="mb-3 text-base font-semibold">Keyboard and mouse</Dialog.Title>
          <dl className="space-y-1">
            {SHORTCUTS.map(({ keys, action }) => (
              <div key={keys} className="flex justify-between gap-4">
                <dt>
                  <kbd className="rounded-sm bg-field px-1.5 py-0.5 font-mono text-xs">{keys}</kbd>
                </dt>
                <dd className="text-right text-muted">{action}</dd>
              </div>
            ))}
          </dl>
          <Dialog.Close className="mt-4 rounded-md border border-line bg-panel-2 px-3 py-1 hover:bg-node">
            Close
          </Dialog.Close>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
