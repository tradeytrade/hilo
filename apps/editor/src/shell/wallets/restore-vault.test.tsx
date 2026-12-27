import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { vault } from "../../runner/runner-store";
import { RestoreVault } from "./restore-vault";

const WORDS = Array.from({ length: 24 }, (_, i) => `word${String(i + 1)}`);
const STRONG = "violet canyon lamp 47 drift";

describe("restore from words", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function fill(text: string): Promise<void> {
    const user = userEvent.setup();
    await user.click(screen.getByLabelText("Recovery words"));
    await user.paste(text);
    await user.type(screen.getByLabelText("Password"), STRONG);
    await user.type(screen.getByLabelText("Repeat the password"), STRONG);
  }

  /** The form loads the password check on demand, which can take over the default second in CI. */
  async function enabled(button: HTMLElement): Promise<void> {
    await vi.waitFor(
      () => {
        expect(button).toBeEnabled();
      },
      { timeout: 10_000 },
    );
  }

  it("waits for all 24 words, then sends them in order, and forgets them on success", async () => {
    const restore = vi.spyOn(vault, "restore").mockResolvedValue();
    render(<RestoreVault onCancel={() => undefined} />);
    await fill(WORDS.slice(0, 23).join(" "));
    expect(screen.getByText("23 of 24 words")).toBeVisible();
    expect(screen.getByRole("button", { name: "Restore vault" })).toBeDisabled();

    const user = userEvent.setup();
    await user.click(screen.getByLabelText("Recovery words"));
    // Line breaks, extra spaces and capitals, as words are often written down.
    await user.paste("\n  WORD24 ");
    expect(screen.getByText("24 of 24 words")).toBeVisible();
    const button = screen.getByRole("button", { name: "Restore vault" });
    await enabled(button);
    await user.click(button);
    expect(restore).toHaveBeenCalledWith(WORDS, STRONG, undefined);
    await vi.waitFor(() => {
      expect(screen.getByLabelText("Recovery words")).toHaveValue("");
    });
  });

  it("keeps the words after a refusal, so one wrong word can be fixed", async () => {
    vi.spyOn(vault, "restore").mockRejectedValue(
      new Error("These words do not derive your saved wallets. Check each word and their order."),
    );
    render(<RestoreVault onCancel={() => undefined} />);
    await fill(WORDS.join(" "));
    const user = userEvent.setup();
    const button = screen.getByRole("button", { name: "Restore vault" });
    await enabled(button);
    await user.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent(/do not derive your saved wallets/);
    expect(screen.getByLabelText("Recovery words")).toHaveValue(WORDS.join(" "));
  });
});
