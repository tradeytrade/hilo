import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { PasswordForm } from "./password-form";
import { judgePassword } from "./password-strength";

describe("new vault passwords", () => {
  it("judges like the runner: length first, then how guessable", async () => {
    expect(await judgePassword("short")).toMatchObject({ ok: false, problem: /12 characters/ });
    expect(await judgePassword("password1234")).toMatchObject({
      ok: false,
      problem: expect.stringMatching(/^Too easy to guess\./) as unknown,
    });
    expect(await judgePassword("violet canyon lamp 47 drift")).toMatchObject({ ok: true });
  });

  it("refuses a long but common password, and explains why", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(() => Promise.resolve());
    render(<PasswordForm confirm submitLabel="Create vault" onSubmit={submit} />);
    await user.type(screen.getByLabelText("Password"), "password1234");
    await user.type(screen.getByLabelText("Repeat the password"), "password1234");
    expect(await screen.findByText(/Too easy to guess/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Create vault" })).toBeDisabled();
    expect(screen.getByRole("meter", { name: "Password strength" })).toHaveAttribute(
      "aria-valuenow",
      "0",
    );
  });

  it("accepts a strong one once it is repeated", async () => {
    const user = userEvent.setup();
    const submit = vi.fn(() => Promise.resolve());
    render(<PasswordForm confirm submitLabel="Create vault" onSubmit={submit} />);
    const strong = "violet canyon lamp 47 drift";
    await user.type(screen.getByLabelText("Password"), strong);
    await user.type(screen.getByLabelText("Repeat the password"), strong);
    const button = screen.getByRole("button", { name: "Create vault" });
    await vi.waitFor(() => {
      expect(button).toBeEnabled();
    });
    await user.click(button);
    expect(submit).toHaveBeenCalledWith(strong);
    // Cleared after use.
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });
});
