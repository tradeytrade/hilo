import { CronSchedule, cronError } from "@hilo/nodes";
import { useMemo, useState, type ReactElement } from "react";
import {
  DAY_NAMES,
  MINUTE_STEPS,
  describeSchedule,
  toCron,
  toPreset,
  type CronPreset,
} from "../../document/cron-presets";

const SELECT = "rounded-sm border border-line bg-field px-1 py-0.5 text-ink";
const KINDS: readonly { readonly kind: CronPreset["kind"]; readonly label: string }[] = [
  { kind: "minutes", label: "Every few minutes" },
  { kind: "hourly", label: "Every hour" },
  { kind: "daily", label: "Every day" },
  { kind: "weekly", label: "Every week" },
  { kind: "monthly", label: "Every month" },
  { kind: "custom", label: "Custom (cron)" },
];

/** A preset of `kind`, keeping what it can of the current one. */
function switchTo(kind: CronPreset["kind"], from: CronPreset): CronPreset {
  const hour = "hour" in from ? from.hour : 9;
  const minute = "minute" in from ? from.minute : 0;
  switch (kind) {
    case "minutes":
      return { kind, every: 15 };
    case "hourly":
      return { kind, minute };
    case "daily":
      return { kind, hour, minute };
    case "weekly":
      return { kind, hour, minute, days: "days" in from ? from.days : [1] };
    case "monthly":
      return { kind, hour, minute, day: "day" in from ? from.day : 1 };
    case "custom":
      return { kind, cron: toCron(from) };
  }
}

function Time({
  preset,
  onChange,
}: {
  readonly preset: Extract<CronPreset, { hour: number }>;
  readonly onChange: (preset: CronPreset) => void;
}): ReactElement {
  const value = `${String(preset.hour).padStart(2, "0")}:${String(preset.minute).padStart(2, "0")}`;
  return (
    <label className="flex items-center gap-1.5">
      <span className="text-muted">at</span>
      <input
        type="time"
        aria-label="Time"
        className={SELECT}
        value={value}
        onChange={(event) => {
          const [hour, minute] = event.target.value.split(":").map(Number);
          if (hour !== undefined && minute !== undefined && !Number.isNaN(hour + minute)) {
            onChange({ ...preset, hour, minute });
          }
        }}
      />
    </label>
  );
}

/**
 * Picks when a Schedule block fires, in words: every few minutes, hourly, daily, weekly on chosen
 * days, monthly, or a custom cron expression. Shows what it means and the next three runs.
 */
export function CronEditor({
  cron,
  timezone,
  onCommit,
}: {
  readonly cron: string;
  readonly timezone: string;
  /** Saves a new expression. Returns why it is not valid, if it is not. */
  readonly onCommit: (cron: string) => string | undefined;
}): ReactElement {
  const preset = toPreset(cron);
  const [custom, setCustom] = useState(cron);
  const [problem, setProblem] = useState<string | undefined>();
  // When the panel opened: the next runs are counted from then.
  const [openedAt] = useState(() => Date.now());
  const commit = (next: CronPreset): void => {
    const expression = toCron(next);
    setCustom(expression);
    setProblem(onCommit(expression));
  };

  const upcoming = useMemo(() => {
    try {
      // English like the rest of the UI, in 24-hour time.
      const format = new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone,
        weekday: "short",
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
      return new CronSchedule(cron, timezone)
        .next(openedAt, 3, 400)
        .map((time) => format.format(time));
    } catch {
      return [];
    }
  }, [cron, timezone, openedAt]);

  return (
    <div className="space-y-1.5" role="group" aria-label="When it runs">
      <select
        aria-label="Repeat"
        className={`${SELECT} w-full`}
        value={preset.kind}
        onChange={(event) => {
          commit(switchTo(event.target.value as CronPreset["kind"], preset));
        }}
      >
        {KINDS.map(({ kind, label }) => (
          <option key={kind} value={kind}>
            {label}
          </option>
        ))}
      </select>

      {preset.kind === "minutes" && (
        <label className="flex items-center gap-1.5">
          <span className="text-muted">every</span>
          <select
            aria-label="Minutes"
            className={SELECT}
            value={preset.every}
            onChange={(event) => {
              commit({ kind: "minutes", every: Number(event.target.value) });
            }}
          >
            {MINUTE_STEPS.map((step) => (
              <option key={step} value={step}>
                {step}
              </option>
            ))}
          </select>
          <span className="text-muted">{preset.every === 1 ? "minute" : "minutes"}</span>
        </label>
      )}

      {preset.kind === "hourly" && (
        <label className="flex items-center gap-1.5">
          <span className="text-muted">at minute</span>
          <input
            type="number"
            min={0}
            max={59}
            aria-label="Minute past the hour"
            className={`${SELECT} w-16`}
            value={preset.minute}
            onChange={(event) => {
              const minute = Number(event.target.value);
              if (Number.isInteger(minute) && minute >= 0 && minute <= 59) {
                commit({ kind: "hourly", minute });
              }
            }}
          />
        </label>
      )}

      {preset.kind === "weekly" && (
        <fieldset className="flex flex-wrap gap-x-2 gap-y-1" aria-label="Days">
          {[1, 2, 3, 4, 5, 6, 0].map((day) => (
            <label key={day} className="flex items-center gap-1">
              <input
                type="checkbox"
                className="accent-brand"
                checked={preset.days.includes(day)}
                onChange={(event) => {
                  const days = event.target.checked
                    ? [...preset.days, day].sort((a, b) => a - b)
                    : preset.days.filter((other) => other !== day);
                  if (days.length > 0) {
                    commit({ ...preset, days });
                  }
                }}
              />
              {DAY_NAMES[day]?.slice(0, 3)}
            </label>
          ))}
        </fieldset>
      )}

      {preset.kind === "monthly" && (
        <label className="flex items-center gap-1.5">
          <span className="text-muted">on day</span>
          <input
            type="number"
            min={1}
            max={31}
            aria-label="Day of the month"
            className={`${SELECT} w-16`}
            value={preset.day}
            onChange={(event) => {
              const day = Number(event.target.value);
              if (Number.isInteger(day) && day >= 1 && day <= 31) {
                commit({ ...preset, day });
              }
            }}
          />
        </label>
      )}

      {(preset.kind === "daily" || preset.kind === "weekly" || preset.kind === "monthly") && (
        <Time preset={preset} onChange={commit} />
      )}

      {preset.kind === "custom" && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const error = cronError(custom);
            setProblem(error ?? onCommit(custom.trim()));
          }}
        >
          <input
            aria-label="Cron expression"
            className={`${SELECT} w-full font-mono text-xs`}
            value={custom}
            onChange={(event) => {
              setCustom(event.target.value);
            }}
            onBlur={() => {
              const error = cronError(custom);
              setProblem(error ?? onCommit(custom.trim()));
            }}
          />
          <span className="text-xs text-muted">minute hour day month weekday</span>
        </form>
      )}

      <p className="text-xs" aria-label="Schedule in words">
        {describeSchedule(cron)} <span className="text-muted">({timezone})</span>
      </p>
      {problem === undefined ? null : (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      )}
      {upcoming.length > 0 && (
        <p className="text-xs text-muted" aria-label="Next runs">
          Next: {upcoming.join(" · ")}
        </p>
      )}
    </div>
  );
}
