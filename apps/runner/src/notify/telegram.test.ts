import { describe, expect, it, vi } from "vitest";
import { MAX_MESSAGE, TelegramNotifier } from "./telegram";

const TOKEN = "123456:SECRET-bot-token_abc";
const env = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "-100200" };

function reply(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

describe("TelegramNotifier", () => {
  it("is not configured without both settings, or with a malformed token", () => {
    expect(new TelegramNotifier({}).configured).toBe(false);
    expect(new TelegramNotifier({ TELEGRAM_BOT_TOKEN: TOKEN }).configured).toBe(false);
    expect(new TelegramNotifier({ ...env, TELEGRAM_BOT_TOKEN: "nope" }).configured).toBe(false);
    expect(new TelegramNotifier(env).configured).toBe(true);
  });

  it("explains how to set it up instead of sending", async () => {
    await expect(new TelegramNotifier({}).send("hi")).rejects.toThrow(/TELEGRAM_BOT_TOKEN/);
  });

  it("sends plain text to the chat, cut to Telegram's limit", async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => Promise.resolve(reply(200, { ok: true })));
    await new TelegramNotifier(env, fetchImpl).send("x".repeat(MAX_MESSAGE + 10));
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(url).toBe(`https://api.telegram.org/bot${TOKEN}/sendMessage`);
    const body = JSON.parse(init?.body as string) as Record<string, unknown>;
    expect(body).toMatchObject({ chat_id: "-100200", disable_web_page_preview: true });
    expect(body).not.toHaveProperty("parse_mode");
    expect(String(body.text)).toHaveLength(MAX_MESSAGE);
  });

  it("never quotes the token in its errors", async () => {
    const offline = new TelegramNotifier(env, () =>
      Promise.reject(new Error(`fetch failed: https://api.telegram.org/bot${TOKEN}/sendMessage`)),
    );
    const refused = new TelegramNotifier(env, () =>
      Promise.resolve(reply(401, { ok: false, description: `Unauthorized for ${TOKEN}` })),
    );
    for (const notifier of [offline, refused]) {
      const error = await notifier.send("hi").then(
        () => undefined,
        (failure: unknown) => failure as Error,
      );
      expect(error?.message).toMatch(/Telegram/);
      expect(error?.message).not.toContain("SECRET");
    }
  });
});
