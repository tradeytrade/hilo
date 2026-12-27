import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { RunnerContext } from "../context";

const Press = z.object({ reason: z.string().trim().min(1).max(200).optional() });
const Reset = z.object({ password: z.string().min(1).max(1024) });

/**
 * The kill switch (M6, review R10). Pressing needs only a session: stopping must always be one
 * click away. Resetting needs the vault password (the mainnet
 * one, if there is a mainnet vault), so a stolen session cannot undo it.
 */
export function killSwitchRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  const { emergency, vaults } = ctx;

  app.get("/api/v1/kill-switch", () => emergency.view());

  app.post("/api/v1/kill-switch", (request) => {
    const { reason } = Press.parse(request.body ?? {});
    const wasOn = emergency.view().on;
    const view = emergency.press(
      reason === undefined ? undefined : `Pressed in the editor: ${reason}`,
    );
    if (!wasOn && ctx.notifier.configured) {
      // Tells the phone too: someone may have pressed it from another tab.
      void ctx.notifier
        .send(`Hilo: the kill switch is on. ${view.reason ?? ""}`)
        .catch(() => undefined);
    }
    return view;
  });

  app.post("/api/v1/kill-switch/reset", async (request) => {
    const { password } = Reset.parse(request.body);
    await vaults.guard.verifyPassword(password);
    return emergency.reset();
  });
}
