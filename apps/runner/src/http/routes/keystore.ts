import type { FastifyInstance } from "fastify";
import { MAINNET_OFF } from "@hilo/chain";
import { z } from "zod";
import type { Keystore, KeystoreStatus } from "../../keystore/keystore";
import { LIMIT_PRESETS, type LimitPreset } from "../../tx/mainnet-limits";
import type { RunnerContext } from "../context";
import { publishMainnet } from "./mainnet";
import { RequestError } from "../errors";

const Password = z.object({ password: z.string().min(1).max(1_024) });
/** The mainnet vault's limits, chosen with it. Ignored for the development one. */
const Create = Password.extend({ limits: z.enum(LIMIT_PRESETS).default("careful") });
const Restore = z.object({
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

/** Vault lifecycle. Bodies and responses of these routes are never logged. */
export function keystoreRoutes(app: FastifyInstance, ctx: RunnerContext): void {
  const { keystore, vaults, vaultReset, limits } = ctx;
  const quiet = { logLevel: "warn" } as const;

  vaultRoutes(app, ctx, "/api/v1/keystore", () => keystore);
  vaultRoutes(
    app,
    ctx,
    "/api/v1/keystore/mainnet",
    () => {
      if (vaults.mainnet === undefined) {
        throw new RequestError(404, MAINNET_OFF);
      }
      return vaults.mainnet;
    },
    (preset) => {
      limits.choose(preset);
      publishMainnet(ctx);
    },
  );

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

/** The same lifecycle for each vault, under its own path. `vault` throws while there is none. */
function vaultRoutes(
  app: FastifyInstance,
  { hub }: RunnerContext,
  base: string,
  vault: () => Keystore,
  onCreated: (limits: LimitPreset) => void = () => undefined,
): void {
  const publish = (keystore: Keystore): KeystoreStatus => {
    const status = keystore.status();
    hub.broadcast({ type: "keystore", status });
    return status;
  };
  const quiet = { logLevel: "warn" } as const;

  app.get(base, () => vault().status());

  app.post(`${base}/create`, quiet, async (request) => {
    const keystore = vault();
    const { password, limits } = Create.parse(request.body);
    const words = await keystore.create(password);
    onCreated(limits);
    return { words, status: publish(keystore) };
  });

  app.post(`${base}/restore`, quiet, async (request) => {
    const keystore = vault();
    const { words, password } = Restore.parse(request.body);
    await keystore.restore(words, password);
    return publish(keystore);
  });

  app.post(`${base}/unlock`, quiet, async (request) => {
    const keystore = vault();
    const { password } = Password.parse(request.body);
    await keystore.unlock(password);
    return publish(keystore);
  });

  app.post(`${base}/reveal`, quiet, async (request) => {
    const keystore = vault();
    const { password } = Password.parse(request.body);
    const words = await keystore.revealBackup(password);
    return { words, status: publish(keystore) };
  });

  app.post(`${base}/verify`, quiet, (request) => {
    const keystore = vault();
    const { answers } = Answers.parse(request.body);
    keystore.verifyBackup(
      Object.fromEntries(
        Object.entries(answers).map(([position, word]) => [Number(position), word]),
      ),
    );
    return publish(keystore);
  });
}
