import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { CronEditor } from "./cron-editor";

function Harness({
  initial,
  saved,
}: {
  initial: string;
  saved: (cron: string) => void;
}): ReactElement {
  const [cron, setCron] = useState(initial);
  return (
    <CronEditor
      cron={cron}
      timezone="UTC"
      onCommit={(next) => {
        saved(next);
        setCron(next);
        return undefined;
      }}
    />
  );
}

describe("CronEditor", () => {
  it("shows a weekly schedule in words, with the next runs", () => {
    render(<Harness initial="0 9 * * 1" saved={vi.fn()} />);
    expect(screen.getByRole("combobox", { name: "Repeat" })).toHaveValue("weekly");
    expect(screen.getByLabelText("Schedule in words")).toHaveTextContent(
      "Every Monday at 09:00 (UTC)",
    );
    expect(screen.getByLabelText("Next runs")).toHaveTextContent(/Mon/);
    expect(screen.getByRole("checkbox", { name: "Mon" })).toBeChecked();
  });

  it("builds the expression from choices", async () => {
    const user = userEvent.setup();
    const saved = vi.fn();
    render(<Harness initial="0 9 * * 1" saved={saved} />);
    await user.click(screen.getByRole("checkbox", { name: "Fri" }));
    expect(saved).toHaveBeenLastCalledWith("0 9 * * 1,5");
    expect(screen.getByLabelText("Schedule in words")).toHaveTextContent(
      "Every Monday and Friday at 09:00",
    );
    await user.selectOptions(screen.getByRole("combobox", { name: "Repeat" }), "minutes");
    expect(saved).toHaveBeenLastCalledWith("*/15 * * * *");
    await user.selectOptions(screen.getByRole("combobox", { name: "Minutes" }), "1");
    expect(saved).toHaveBeenLastCalledWith("* * * * *");
    await user.selectOptions(screen.getByRole("combobox", { name: "Repeat" }), "daily");
    expect(saved).toHaveBeenLastCalledWith("0 9 * * *");
  });

  it("never unchecks the last day", async () => {
    const user = userEvent.setup();
    const saved = vi.fn();
    render(<Harness initial="0 9 * * 1" saved={saved} />);
    await user.click(screen.getByRole("checkbox", { name: "Mon" }));
    expect(saved).not.toHaveBeenCalled();
  });

  it("explains a custom expression that is not valid, and keeps the old one", async () => {
    const user = userEvent.setup();
    const saved = vi.fn();
    render(<Harness initial="0 8-17 * * *" saved={saved} />);
    const field = screen.getByRole("textbox", { name: "Cron expression" });
    await user.clear(field);
    await user.type(field, "99 * * * *{Enter}");
    expect(screen.getByRole("alert")).toHaveTextContent(/minute must be between 0 and 59/);
    expect(saved).not.toHaveBeenCalled();
  });
});
