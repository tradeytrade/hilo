import type { FastifyInstance } from "fastify";
import { TELEGRAM_SETUP } from "../../notify/telegram";
import type { RunnerContext } from "../context";
import { RequestError } from "../errors";

/** Whether Telegram is set up, and a test message to check it. */
export function notifyRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  const { notifier } = ctx;

  app.get("/api/v1/notify", () => ({ telegram: notifier.configured }));

  app.post("/api/v1/notify/test", async () => {
    if (!notifier.configured) {
      throw new RequestError(400, TELEGRAM_SETUP);
    }
    try {
      await notifier.send("Hilo test message: notifications reach this chat.");
    } catch (error) {
      throw new RequestError(400, error instanceof Error ? error.message : String(error));
    }
    return { sent: true };
  });
}
