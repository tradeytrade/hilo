import { existsSync, rmSync, writeFileSync } from "node:fs";
import { loadConfig } from "./config";
import { createContext } from "./create-context";
import { loggableError } from "./http/errors";
import { createLogger } from "./http/logging";
import { buildServer, listen } from "./http/server";
import { ENV_FILE } from "./paths";

/**
 * Loads the repository's `.env` if present, and no other: a `.env` in the folder the runner was
 * started from could point it at another data folder or RPC. Real environment variables win.
 */
function loadDotEnv(): void {
  if (existsSync(ENV_FILE)) {
    process.loadEnvFile(ENV_FILE);
  }
}

/** Last resort: report what failed without its message, which could hold anything. */
function crash(error: unknown): never {
  process.stderr.write(`Hilo runner stopped: ${JSON.stringify(loggableError(error))}\n`);
  process.exit(1);
}

async function main(): Promise<void> {
  loadDotEnv();
  const config = loadConfig(process.env);
  const context = createContext(config, process.env);
  const app = await buildServer(context, { logger: createLogger() });

  const shutdown = (signal: string): void => {
    app.log.info({ signal }, "Shutting down runner");
    context.close();
    void app.close().then(() => process.exit(0));
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);

  const address = await listen(app, config);
  context.scheduler.start();
  app.log.info(
    { address, mainnetEnabled: context.mainnet.isOn() },
    "Hilo runner listening (loopback only)",
  );
  const [editor] = config.editorOrigins;
  // A one-time code, in the URL fragment, which browsers never send to a server (ADR-0018).
  const linkOf = (code: string): string => `${editor ?? address}/#code=${code}`;
  const linkFile = process.env.HILO_LINK_FILE;
  const publish = (code: string): void => {
    if (linkFile !== undefined && linkFile !== "") {
      writeFileSync(linkFile, `${linkOf(code)}\n`, { mode: 0o600 });
    }
  };
  const { sessions } = context.auth;
  publish(sessions.startCode());
  sessions.onNewCode((code) => {
    publish(code);
    process.stdout.write(`Link used. For another tab, open: ${linkOf(code)}\n`);
  });
  if (linkFile !== undefined && linkFile !== "") {
    process.once("exit", () => {
      rmSync(linkFile, { force: true });
    });
  }
  process.stdout.write(
    `\nOpen Hilo (this link works once): ${linkOf(sessions.startCode())}\n` +
      `Data folder: ${config.dataDir}\n\n`,
  );
}

process.on("uncaughtException", crash);
process.on("unhandledRejection", crash);
main().catch((error: unknown) => {
  if (error instanceof Error && error.message.startsWith("Invalid runner configuration")) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  if (error instanceof Error && error.message.startsWith("Refusing to bind")) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  crash(error);
});
