import { CalendarClock, Clock, SlidersHorizontal, Wallet } from "lucide-react";
import { Tabs } from "radix-ui";
import type { ReactElement } from "react";
import { useUi, type InspectorTab } from "../ui-store";
import { HistoryTab } from "./history-tab";
import { PropertiesTab } from "./properties-tab";
import { SchedulesTab } from "./schedule/schedules-tab";
import { WalletsTab } from "./wallets-tab";

const TAB_TRIGGER =
  "flex flex-auto items-center justify-center gap-1 border-b-2 border-transparent px-1 py-2 text-xs " +
  "[&>svg]:hidden min-[1600px]:[&>svg]:block " +
  "text-muted hover:text-ink data-[state=active]:border-brand data-[state=active]:text-ink";
const TAB_CONTENT = "min-h-0 flex-1 overflow-y-auto p-2.5";

export function Inspector(): ReactElement {
  const tab = useUi((state) => state.inspectorTab);
  return (
    <aside aria-label="Inspector" className="row-span-2 flex min-h-0 flex-col border-l border-line">
      <Tabs.Root
        value={tab}
        onValueChange={(value) => {
          useUi.setState({ inspectorTab: value as InspectorTab });
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <Tabs.List aria-label="Inspector sections" className="flex border-b border-line">
          <Tabs.Trigger value="wallets" className={TAB_TRIGGER}>
            <Wallet className="size-3.5" aria-hidden="true" />
            Wallets
          </Tabs.Trigger>
          <Tabs.Trigger value="properties" className={TAB_TRIGGER}>
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            Properties
          </Tabs.Trigger>
          <Tabs.Trigger value="history" className={TAB_TRIGGER}>
            <Clock className="size-3.5" aria-hidden="true" />
            History
          </Tabs.Trigger>
          <Tabs.Trigger value="schedules" className={TAB_TRIGGER}>
            <CalendarClock className="size-3.5" aria-hidden="true" />
            Schedules
          </Tabs.Trigger>
        </Tabs.List>
        <Tabs.Content value="wallets" className={TAB_CONTENT}>
          <WalletsTab />
        </Tabs.Content>
        <Tabs.Content value="properties" className={TAB_CONTENT}>
          <PropertiesTab />
        </Tabs.Content>
        <Tabs.Content value="history" className={TAB_CONTENT}>
          <HistoryTab />
        </Tabs.Content>
        <Tabs.Content value="schedules" className={TAB_CONTENT}>
          <SchedulesTab />
        </Tabs.Content>
      </Tabs.Root>
    </aside>
  );
}
