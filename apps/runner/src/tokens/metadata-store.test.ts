import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startTestRunner, type TestRunner } from "../testing/runner";
import { MAX_IMAGE_BYTES } from "./metadata-store";

const ascii = (text: string): number[] => Array.from(text, (char) => char.charCodeAt(0));
const PNG = Uint8Array.from([0x89, ...ascii("PNG"), 13, 10, 26, 10, 1, 2, 3]);

describe("token metadata files", () => {
  let runner: TestRunner;
  beforeEach(async () => {
    runner = await startTestRunner();
  });
  afterEach(async () => {
    await runner.close();
  });

  const upload = (data: Uint8Array) =>
    runner.call("POST", "/api/v1/metadata/images", { data: Buffer.from(data).toString("base64") });
  /** As a wallet on this computer reads it: without a session. */
  const read = (file: string) =>
    runner.app.inject({ url: `/meta/${file}`, headers: { host: "127.0.0.1:4317" } });

  it("stores an image once, named by its content, and serves it without a session", async () => {
    const first = (await upload(PNG)).json<{ image: string }>().image;
    expect(first).toMatch(/^[0-9a-f]{32}\.png$/);
    expect((await upload(PNG)).json<{ image: string }>().image).toBe(first);
    const served = await read(first);
    expect(served.statusCode).toBe(200);
    expect(served.headers).toMatchObject({
      "content-type": "image/png",
      "x-content-type-options": "nosniff",
    });
    expect([...served.rawPayload]).toEqual([...PNG]);
  });

  it.each([
    ["webp", [...ascii("RIFF"), 0, 0, 0, 0, ...ascii("WEBP")]],
    ["gif", ascii("GIF89a...")],
    ["jpg", [0xff, 0xd8, 0xff, 0xe0]],
  ])("takes a %s", async (kind, data) => {
    const { image } = (await upload(Uint8Array.from(data))).json<{ image: string }>();
    expect(image.split(".")[1]).toBe(kind);
  });

  it("refuses anything but a bitmap, and large files", async () => {
    const svg = await upload(Uint8Array.from(ascii("<svg onload='x'/>")));
    expect(svg.statusCode).toBe(400);
    expect(svg.json<{ error: string }>().error).toMatch(/PNG, JPEG, GIF or WebP/);
    const large = new Uint8Array(MAX_IMAGE_BYTES + 1);
    large.set(PNG);
    expect((await upload(large)).statusCode).toBeGreaterThanOrEqual(400);
  });

  it("serves only its own files", async () => {
    for (const file of ["..%2Fhilo.db", "hilo.db", `${"0".repeat(32)}.png`, "x.json"]) {
      expect((await read(file)).statusCode).toBe(404);
    }
  });

  it("refuses an upload without a session", async () => {
    const refused = await runner.app.inject({
      method: "POST",
      url: "/api/v1/metadata/images",
      headers: { host: "127.0.0.1:4317" },
      payload: { data: "" },
    });
    expect(refused.statusCode).toBe(401);
  });

  it("refuses a metadata file whose image it does not have", () => {
    const { metadata } = runner.ctx;
    const file = { name: "A", symbol: "A", description: "", image: `${"0".repeat(32)}.png` };
    expect(() => metadata.saveMetadata(file)).toThrow(/not stored in this runner/);
  });
});
