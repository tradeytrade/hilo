import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImageField } from "./image-field";

const IMAGE = `${"a".repeat(64)}.png`;

describe("ImageField", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const answer = (status: number, body: unknown) => {
    const fetched = vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));
    vi.stubGlobal("fetch", fetched);
    return fetched;
  };
  const file = new File([new Uint8Array([1, 2, 3])], "logo.png", { type: "image/png" });

  it("stores the image in the runner and keeps its name", async () => {
    const fetched = answer(200, { image: IMAGE });
    const onCommit = vi.fn(() => undefined);
    render(<ImageField label="Image" image="" onCommit={onCommit} />);
    await userEvent.upload(screen.getByLabelText("Image"), file);
    await vi.waitFor(() => {
      expect(onCommit).toHaveBeenCalledWith(IMAGE);
    });
    expect(fetched).toHaveBeenCalledWith(
      "/api/v1/metadata/images",
      expect.objectContaining({ body: JSON.stringify({ data: "AQID" }) }),
    );
  });

  it("shows the runner's reason when it refuses", async () => {
    answer(400, { error: "Use a PNG, JPEG, GIF or WebP image." });
    const onCommit = vi.fn(() => undefined);
    render(<ImageField label="Image" image="" onCommit={onCommit} />);
    await userEvent.upload(screen.getByLabelText("Image"), file);
    expect(await screen.findByText(/Use a PNG/)).toBeTruthy();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("previews the image and removes it", async () => {
    const onCommit = vi.fn(() => undefined);
    render(<ImageField label="Image" image={IMAGE} onCommit={onCommit} />);
    expect(screen.getByRole("img").getAttribute("src")).toBe(`/meta/${IMAGE}`);
    await userEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(onCommit).toHaveBeenCalledWith("");
  });
});
