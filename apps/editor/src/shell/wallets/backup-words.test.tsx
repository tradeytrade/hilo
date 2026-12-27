import { createEvent, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { vaultOf } from "../../runner/runner-store";
import { BackupWords } from "./backup-words";

const WORDS = Array.from({ length: 24 }, (_, i) => `word${String(i + 1)}`);

describe("backup words", () => {
  it("offers no way to copy them: no button, and copying the list is refused", () => {
    render(
      <BackupWords
        words={WORDS}
        vault={vaultOf("development")}
        check={[1, 2, 3]}
        onDone={() => undefined}
      />,
    );
    expect(screen.queryByRole("button", { name: /copy/i })).not.toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Recovery words" });
    for (const create of [createEvent.copy, createEvent.cut, createEvent.contextMenu]) {
      const event = create(list);
      fireEvent(list, event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(list).toHaveClass("select-none");
  });
});
