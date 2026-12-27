import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { LinesField } from "./lines-field";

describe("LinesField", () => {
  it("commits pasted text as one item per line, once, when left", () => {
    const onCommit = vi.fn(() => undefined);
    render(<LinesField label="Addresses" lines={["a"]} onCommit={onCommit} />);
    const field = screen.getByLabelText("Addresses");
    fireEvent.change(field, { target: { value: "a\n b, c;\n\n" } });
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(["a", "b", "c"]);
  });

  it("keeps the text and says what is wrong", () => {
    render(<LinesField label="Addresses" lines={[]} onCommit={() => "Not an address."} />);
    const field = screen.getByLabelText("Addresses");
    fireEvent.change(field, { target: { value: "nope" } });
    fireEvent.blur(field);
    expect(field).toHaveValue("nope");
    expect(screen.getByText("Not an address.")).toBeInTheDocument();
  });
});
