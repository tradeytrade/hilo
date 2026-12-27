import { toPreset } from "../../document/cron-presets";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const time = (hour: number, minute: number): string =>
  `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;

/** "0 9 * * 1" → "Mon 09:00", short enough for a block. Falls back to the expression itself. */
export function describeCron(cron: string): string {
  const preset = toPreset(cron);
  switch (preset.kind) {
    case "minutes":
      return preset.every === 1 ? "Every minute" : `Every ${String(preset.every)} min`;
    case "hourly":
      return `Hourly at :${String(preset.minute).padStart(2, "0")}`;
    case "daily":
      return `Daily ${time(preset.hour, preset.minute)}`;
    case "weekly": {
      const days = preset.days.join(",");
      const names =
        days === "1,2,3,4,5"
          ? "Mon–Fri"
          : days === "0,6"
            ? "Sat, Sun"
            : preset.days.map((day) => DAYS[day] ?? "").join(", ");
      return `${names} ${time(preset.hour, preset.minute)}`;
    }
    case "monthly":
      return `Monthly, day ${String(preset.day)}, ${time(preset.hour, preset.minute)}`;
    case "custom":
      return preset.cron;
  }
}
