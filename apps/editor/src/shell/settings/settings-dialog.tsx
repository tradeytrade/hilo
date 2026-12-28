import { X } from "lucide-react";
import { Dialog, Tabs } from "radix-ui";
import type { ReactElement } from "react";
import { useUi, type SettingsPage } from "../../ui-store";
import { AutoSigningPage } from "../auto-signing/auto-signing-page";
import { MainnetSettings } from "./mainnet-settings";

const PAGES: readonly { readonly page: SettingsPage; readonly label: string }[] = [
  { page: "mainnet", label: "Mainnet" },
  { page: "auto-signing", label: "Auto-signing" },
];

export function SettingsDialog(): ReactElement {
  const page = useUi((state) => state.settingsPage);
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
          className="fixed top-1/2 left-1/2 z-50 max-h-[92vh] w-[560px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-line-strong bg-panel p-5 shadow-window"
        >
          <div className="mb-4 flex items-center justify-between">
            <Dialog.Title className="text-base font-semibold">Settings</Dialog.Title>
            <Dialog.Close aria-label="Close" className="rounded-md p-1 text-muted hover:text-ink">
              <X className="size-4" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <Tabs.Root
            value={page}
            onValueChange={(value) => {
              const next = PAGES.find((each) => each.page === value);
              if (next !== undefined) {
                useUi.setState({ settingsPage: next.page });
              }
            }}
          >
            <Tabs.List aria-label="Settings pages" className="mb-4 flex gap-4 border-b border-line">
              {PAGES.map((each) => (
                <Tabs.Trigger
                  key={each.page}
                  value={each.page}
                  className="-mb-px border-b-2 border-transparent pb-1.5 text-muted hover:text-ink data-[state=active]:border-brand data-[state=active]:text-ink"
                >
                  {each.label}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
            <Tabs.Content value="mainnet">
              <MainnetSettings />
            </Tabs.Content>
            <Tabs.Content value="auto-signing">
              <AutoSigningPage />
            </Tabs.Content>
          </Tabs.Root>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
