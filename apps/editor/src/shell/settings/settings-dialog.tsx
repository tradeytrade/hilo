import { X } from "lucide-react";
import { Dialog } from "radix-ui";
import type { ReactElement } from "react";
import { useUi } from "../../ui-store";
import { MainnetSettings } from "./mainnet-settings";

export function SettingsDialog(): ReactElement {
  const open = useUi((state) => state.settings);
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        useUi.setState({ settings: next });
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-chrome/70" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed top-1/2 left-1/2 z-50 max-h-[92vh] w-[480px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-line-strong bg-panel p-5 shadow-window"
        >
          <div className="mb-4 flex items-center justify-between">
            <Dialog.Title className="text-base font-semibold">Settings</Dialog.Title>
            <Dialog.Close aria-label="Close" className="rounded-md p-1 text-muted hover:text-ink">
              <X className="size-4" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <MainnetSettings />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
