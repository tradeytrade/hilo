import websocket from "@fastify/websocket";
import Fastify, { type FastifyInstance } from "fastify";
import { STATUS_CODES } from "node:http";
import type { AddressInfo } from "node:net";
import type { Logger } from "pino";
import { z } from "zod";
import { assertLoopbackHost, type RunnerConfig } from "../config";
import { mainnetSendingLocked } from "../tx/mainnet-lock";
import type { RunnerContext } from "./context";
import { errorHandler, RequestError } from "./errors";
import { keystoreRoutes } from "./routes/keystore";
import { killSwitchRoutes } from "./routes/kill-switch";
import { metadataRoutes } from "./routes/metadata";
import { notifyRoutes } from "./routes/notify";
import { scheduleRoutes } from "./routes/schedules";
import { runRoutes } from "./routes/runs";
import { scriptRoutes } from "./routes/scripts";
import { transactionRoutes } from "./routes/transactions";
import { walletRoutes } from "./routes/wallets";

export const RUNNER_VERSION = "0.4.0";

const Hello = z.object({
  nonce: z.string().regex(/^[0-9a-f]{64}$/),
  session: z.string().regex(/^[0-9a-f]{32}$/),
});
const Claim = z.object({ code: z.string().max(200) });
const EndOthers = z.object({ password: z.string().min(1).max(1024) });
const SESSION_ENDED =
  "This tab's runner session has ended. Open the newest link the runner printed.";

export interface HealthResponse {
  readonly status: "ok";
  readonly version: string;
  readonly mainnetEnabled: boolean;
}

declare module "fastify" {
  interface FastifyContextConfig {
    /** Reachable without a session (health, hello, claim). */
    readonly public?: boolean;
    /** Authenticated by a WebSocket ticket instead of a session. */
    readonly ticket?: boolean;
  }
}

export interface BuildServerOptions {
  /** Defaults to no logging. main.ts passes the real logger. */
  readonly logger?: Logger;
}

/** Host headers that name this runner, for the port it actually listens on. */
function hostsFor(app: FastifyInstance, config: RunnerConfig): string[] {
  const address = app.server.address() as AddressInfo | null;
  const port = String(address?.port ?? config.port);
  return [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
}

function originsFor(app: FastifyInstance, config: RunnerConfig): string[] {
  return [...config.editorOrigins, ...hostsFor(app, config).map((host) => `http://${host}`)];
}

/** Builds the runner app without listening, so tests can use `app.inject()`. */
export async function buildServer(
  ctx: RunnerContext,
  options: BuildServerOptions = {},
): Promise<FastifyInstance> {
  const { config, auth, keystore, vaults, hub } = ctx;
  const app = Fastify({
    ...(options.logger === undefined ? { logger: false } : { loggerInstance: options.logger }),
    bodyLimit: 1024 * 1024,
  }) as unknown as FastifyInstance;
  auth.bind(
    () => originsFor(app, config),
    () => hostsFor(app, config),
  );
  app.setErrorHandler(errorHandler);
  // JSON only: no other body type reaches a route (415).
  app.removeContentTypeParser("text/plain");
  app.setNotFoundHandler((_request, reply) => {
    void reply.status(404).send({ error: "Not found." });
  });

  // Every request: right host, allowed origin, then a session or a ticket.
  app.addHook("onRequest", async (request, reply) => {
    const { config: route } = request.routeOptions;
    const refusal =
      auth.checkHost(request.headers.host) ??
      auth.checkOrigin(request.headers.origin) ??
      (route.public === true
        ? undefined
        : route.ticket === true
          ? auth.redeemTicket((request.query as { ticket?: string }).ticket)
          : auth.checkSession(request.headers.authorization));
    if (refusal !== undefined) {
      if (request.headers.upgrade?.toLowerCase() === "websocket") {
        // Mid-upgrade, a normal reply never reaches the socket: answer on it directly.
        reply.hijack();
        const body = JSON.stringify({ error: refusal.message });
        const head = [
          `HTTP/1.1 ${String(refusal.status)} ${STATUS_CODES[refusal.status] ?? ""}`,
          "Connection: close",
          "Content-Type: application/json",
          `Content-Length: ${String(Buffer.byteLength(body))}`,
        ];
        reply.raw.socket?.end(`${head.join("\r\n")}\r\n\r\n${body}`);
        return reply;
      }
      await reply.status(refusal.status).send({ error: refusal.message });
      return reply;
    }
    if (route.public !== true) {
      vaults.touch(request.method !== "GET" && request.method !== "HEAD");
    }
    return undefined;
  });

  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });

  app.get("/api/v1/health", { config: { public: true } }, (): HealthResponse => {
    return { status: "ok", version: RUNNER_VERSION, mainnetEnabled: config.mainnetEnabled };
  });

  // Public, so the editor can check who it is talking to before it sends its session.
  app.post("/api/v1/hello", { config: { public: true } }, async (request, reply) => {
    const { nonce, session } = Hello.parse(request.body);
    const proof = auth.sessions.prove(session, nonce);
    if (proof === undefined) {
      return reply.status(401).send({ error: SESSION_ENDED });
    }
    return { proof };
  });

  // Public: the one-time code from the printed link is the credential (ADR-0018).
  app.post("/api/v1/session/claim", { config: { public: true } }, async (request, reply) => {
    const { code } = Claim.parse(request.body);
    const session = auth.sessions.claim(code);
    if (session === undefined) {
      return reply.status(401).send({
        error:
          "This link was already used, or is from an earlier start of the runner. Open the newest link the runner printed.",
      });
    }
    return { session };
  });

  app.post("/api/v1/session/invite", (request) => {
    const id = auth.sessionOf(request.headers.authorization);
    if (id === undefined) {
      throw new RequestError(401, SESSION_ENDED);
    }
    return { code: auth.sessions.invite(id) };
  });

  // Ends every other tab's session (e.g. one that may have been copied). Needs the vault password,
  // so a stolen session cannot lock the user out of their own tabs.
  app.post("/api/v1/session/end-others", async (request) => {
    const { password } = EndOthers.parse(request.body);
    const id = auth.sessionOf(request.headers.authorization);
    if (id === undefined) {
      throw new RequestError(401, SESSION_ENDED);
    }
    await vaults.guard.verifyPassword(password);
    return { ended: auth.sessions.endOthers(id) };
  });

  app.delete("/api/v1/session", (request) => {
    const id = auth.sessionOf(request.headers.authorization);
    if (id !== undefined) {
      auth.sessions.forget(id);
    }
    return { ok: true };
  });

  app.get("/api/v1/session", (request) => ({
    version: RUNNER_VERSION,
    mainnetEnabled: config.mainnetEnabled,
    keystore: keystore.status(),
    // Null while mainnet is off.
    // Whether this tab still has to type a network's name for its first mainnet send.
    mainnetConfirmed: ctx.broker.hasTypedNetwork(auth.sessionOf(request.headers.authorization)),
    mainnetSendingLocked: mainnetSendingLocked(),
    mainnetKeystore: vaults.mainnet?.status() ?? null,
    killSwitch: ctx.emergency.view(),
  }));

  app.post("/api/v1/ws-ticket", () => ({ ticket: auth.issueTicket() }));

  app.get("/api/v1/events", { websocket: true, config: { ticket: true } }, (socket) => {
    const remove = hub.add({
      send: (data) => {
        socket.send(data);
      },
    });
    for (const vault of vaults.all()) {
      socket.send(JSON.stringify({ type: "keystore", status: vault.status() }));
    }
    socket.on("close", remove);
    // The socket only listens; anything an editor sends is ignored.
  });

  keystoreRoutes(app, ctx);
  walletRoutes(app, ctx);
  scriptRoutes(app, ctx);
  runRoutes(app, ctx);
  transactionRoutes(app, ctx);
  killSwitchRoutes(app, ctx);
  notifyRoutes(app, ctx);
  scheduleRoutes(app, ctx);
  metadataRoutes(app, ctx);
  return app;
}

/** Listens on the configured loopback address. Re-checks the host right before binding. */
export async function listen(app: FastifyInstance, config: RunnerConfig): Promise<string> {
  assertLoopbackHost(config.host);
  return app.listen({ host: config.host, port: config.port });
}
