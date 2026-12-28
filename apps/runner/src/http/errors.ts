import { HiloError } from "@hilo/engine";
import { ChainError } from "@hilo/chain";
import type { FastifyError, FastifyReply, FastifyRequest } from "fastify";
import { ZodError } from "zod";
import { KeystoreError } from "../keystore/keystore";
import { VaultDamagedError } from "../keystore/vault";
import { PolicyError } from "../policies/policies";

/** A failure whose message is safe and useful to show. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "RequestError";
  }
}

const KEYSTORE_STATUS: Record<KeystoreError["code"], number> = {
  exists: 409,
  missing: 404,
  locked: 423,
  "weak-password": 400,
  "wrong-password": 401,
  "same-password": 409,
  "other-seed": 409,
  throttled: 429,
  "backup-required": 428,
  "backup-wrong": 400,
  "no-backup-check": 409,
  busy: 429,
  mismatch: 409,
  "bad-words": 400,
};

export interface SafeError {
  readonly status: number;
  readonly message: string;
}

/**
 * Maps any error to a status and a message that never echoes what the client sent. JSON parse
 * errors, for instance, quote the body, which may hold a password.
 */
export function toSafeError(error: unknown): SafeError {
  if (error instanceof RequestError) {
    return { status: error.status, message: error.message };
  }
  if (error instanceof KeystoreError) {
    return { status: KEYSTORE_STATUS[error.code], message: error.message };
  }
  if (error instanceof PolicyError) {
    return { status: 409, message: error.message };
  }
  if (error instanceof VaultDamagedError) {
    return { status: 500, message: error.message };
  }
  if (error instanceof HiloError || error instanceof ChainError) {
    return { status: 400, message: error.message };
  }
  if (error instanceof ZodError) {
    // Only top-level field names: deeper paths can be keys the client chose, e.g. in a record.
    const fields = [
      ...new Set(error.issues.map(({ path }) => (typeof path[0] === "string" ? path[0] : "body"))),
    ];
    return { status: 400, message: `Invalid request: check ${fields.join(", ")}.` };
  }
  const fastify = error as Partial<FastifyError>;
  if (fastify.code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
    return { status: 415, message: "Send JSON (Content-Type: application/json)." };
  }
  if (fastify.code === "FST_ERR_CTP_BODY_TOO_LARGE") {
    return { status: 413, message: "The request is too large." };
  }
  if (typeof fastify.statusCode === "number" && fastify.statusCode < 500) {
    return { status: fastify.statusCode, message: "The request is not valid." };
  }
  return { status: 500, message: "Internal error. See the runner's console." };
}

/** What may be logged about an error: its kind and where it happened, never its message. */
export function loggableError(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) {
    return { type: typeof error };
  }
  const safe = toSafeError(error);
  const frames = (error.stack ?? "")
    .split("\n")
    .filter((line) => line.trimStart().startsWith("at "))
    .slice(0, 8)
    .map((line) => line.trim());
  return {
    type: error.name,
    code: (error as Partial<FastifyError>).code,
    status: safe.status,
    // Messages of our own errors are written for the user and contain no secrets.
    ...(safe.status < 500 || error instanceof VaultDamagedError ? { message: safe.message } : {}),
    frames,
  };
}

export function errorHandler(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  const safe = toSafeError(error);
  if (safe.status >= 500) {
    request.log.error({ failure: loggableError(error) }, "Request failed");
  }
  void reply.status(safe.status).send({ error: safe.message });
}
