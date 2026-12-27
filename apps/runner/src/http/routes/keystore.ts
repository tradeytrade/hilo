import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Keystore } from "../../keystore/keystore";
import type { RunnerContext } from "../context";
import { RequestError } from "../errors";

const Password = z.object({ password: z.string().min(1).max(1_024) });
/** The typed phrase that creates the mainnet vault. Ignored for the development one. */
const Confirm = z.string().max(100).optional();
const Create = Password.extend({ confirm: Confirm });
const Restore = z.object({
  confirm: Confirm,
  words: z.array(z.string().max(16)).length(24),
  password: z.string().min(1).max(1_024),
});
const Reset = z.object({
  password: z.string().min(1).max(1_024),
  confirm: z.string().max(100),
});
const Answers = z.object({
  answers: z.record(z.string().regex(/^\d{1,2}$/), z.string().max(16)),
});

/** What the person types to set up the mainnet vault (ADR-0028). The editor shows the same words. */
export const MAINNET_PHRASE = "create mainnet vault";

/** Vault lifecycle. Bodies and responses of these routes are never logged. */
export function keystoreRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  const { keystore, vaults, vaultReset } = ctx;
  const quiet = { logLevel: "warn" } as const;

  vaultRoutes(app, ctx, keystore, "/api/v1/keystore");
  // Without HILO_ENABLE_MAINNET=true these routes do not exist (404).
  if (vaults.mainnet !== undefined) {
    vaultRoutes(app, ctx, vaults.mainnet, "/api/v1/keystore/mainnet");
  }

  /** Locks both vaults: a lock by hand means "nothing signs now". */
  app.post("/api/v1/keystore/lock", () => {
    vaults.lock();
    return keystore.status();
  });

  /** What a reset of the development vault would remove and keep. Reads no network. */
  app.get("/api/v1/keystore/reset", () => vaultReset.preview());

  /** What the vault's wallets hold, on every network a removal checks: shown before a reset. */
  app.get("/api/v1/keystore/reset/balances", async () => ({
    balances: await vaultReset.balances(),
  }));

  /** Resets the development vault (password and typed confirmation). Scripts stay. */
  app.post("/api/v1/keystore/reset", quiet, async (request) => {
    const { password, confirm } = Reset.parse(request.body);
    await vaultReset.reset(password, confirm);
    return keystore.status();
  });
}

/** The same lifecycle for each vault, under its own path. */
function vaultRoutes(
  app: FastifyInstance,
  { hub }: RunnerContext,
  keystore: Keystore,
  base: string,
): void {
  const publish = (): void => {
    hub.broadcast({ type: "keystore", status: keystore.status() });
  };
  const quiet = { logLevel: "warn" } as const;
  /** Real money: the vault is only made by someone who typed what they are doing. */
  const confirmed = (typed: string | undefined): void => {
    if (keystore.kind === "mainnet" && typed?.trim().toLowerCase() !== MAINNET_PHRASE) {
      throw new RequestError(400, `Type "${MAINNET_PHRASE}" to confirm.`);
    }
  };

  app.get(base, () => keystore.status());

  app.post(`${base}/create`, quiet, async (request) => {
    const { password, confirm } = Create.parse(request.body);
    confirmed(confirm);
    const words = await keystore.create(password);
    publish();
    return { words, status: keystore.status() };
  });

  app.post(`${base}/restore`, quiet, async (request) => {
    const { words, password, confirm } = Restore.parse(request.body);
    confirmed(confirm);
    await keystore.restore(words, password);
    publish();
    return keystore.status();
  });

  app.post(`${base}/unlock`, quiet, async (request) => {
    const { password } = Password.parse(request.body);
    await keystore.unlock(password);
    publish();
    return keystore.status();
  });

  app.post(`${base}/reveal`, quiet, async (request) => {
    const { password } = Password.parse(request.body);
    const words = await keystore.revealBackup(password);
    publish();
    return { words, status: keystore.status() };
  });

  app.post(`${base}/verify`, quiet, (request) => {
    const { answers } = Answers.parse(request.body);
    keystore.verifyBackup(
      Object.fromEntries(
        Object.entries(answers).map(([position, word]) => [Number(position), word]),
      ),
    );
    publish();
    return keystore.status();
  });
}
