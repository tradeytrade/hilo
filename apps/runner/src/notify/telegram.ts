/** Telegram refuses longer messages. */
export const MAX_MESSAGE = 4096;

export interface Notifier {
  /** Whether messages can go anywhere. */
  readonly configured: boolean;
  /** Sends one message. Rejects with a readable reason (never quoting the bot token). */
  send(text: string): Promise<void>;
}

/** Explains how to set Telegram up; shown where a message could not be sent. */
export const TELEGRAM_SETUP =
  "Telegram is not set up: add TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID to .env and restart the runner.";

/**
 * Telegram's Bot API, with the token and chat from .env. Messages are plain text (no parse mode),
 * so nothing in a message can be read as markup or links that Telegram formats.
 */
export class TelegramNotifier implements Notifier {
  readonly #token: string | undefined;
  readonly #chatId: string | undefined;

  constructor(
    env: Readonly<Record<string, string | undefined>>,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    const token = env.TELEGRAM_BOT_TOKEN?.trim();
    const chatId = env.TELEGRAM_CHAT_ID?.trim();
    // A token is "<bot id>:<secret>"; anything else would only fail later, less clearly.
    this.#token = token !== undefined && /^\d+:[\w-]+$/.test(token) ? token : undefined;
    this.#chatId = chatId === undefined || chatId === "" ? undefined : chatId;
  }

  get configured(): boolean {
    return this.#token !== undefined && this.#chatId !== undefined;
  }

  async send(text: string): Promise<void> {
    if (this.#token === undefined || this.#chatId === undefined) {
      throw new Error(TELEGRAM_SETUP);
    }
    const message = text.length > MAX_MESSAGE ? `${text.slice(0, MAX_MESSAGE - 1)}…` : text;
    let response: Response;
    try {
      response = await this.fetchImpl(`https://api.telegram.org/bot${this.#token}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: this.#chatId,
          text: message,
          disable_web_page_preview: true,
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      // The error would quote the URL, which holds the token.
      throw new Error(
        "Telegram could not be reached. Check the internet connection and try again.",
      );
    }
    if (!response.ok) {
      const answer = (await response.json().catch(() => ({}))) as { description?: unknown };
      const description =
        typeof answer.description === "string"
          ? answer.description.replaceAll(this.#token, "<token>")
          : `HTTP ${String(response.status)}`;
      throw new Error(
        `Telegram refused the message (${description}). Check TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID in .env.`,
      );
    }
  }
}
