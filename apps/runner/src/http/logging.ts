import { pino, type DestinationStream, type Logger } from "pino";
import { loggableError } from "./errors";

/** Paths that must never reach a log line, whatever logs them. */
export const REDACTED = [
  "req.headers.authorization",
  "*.password",
  "*.words",
  "*.answers",
  "*.mnemonic",
  "*.token",
  "*.ticket",
  "*.code",
  "*.session",
];

/**
 * The runner's logger. Requests are logged as method and path only: no headers, no query (the
 * WebSocket ticket travels there), no bodies. Errors are logged by kind, never by message.
 */
export function createLogger(destination?: DestinationStream, level = "info"): Logger {
  const options = {
    level,
    redact: { paths: REDACTED, censor: "[redacted]" },
    serializers: {
      req: (request: { method?: string; url?: string }) => ({
        method: request.method,
        path: (request.url ?? "").split("?")[0],
      }),
      err: loggableError,
    },
  };
  return destination === undefined ? pino(options) : pino(options, destination);
}
