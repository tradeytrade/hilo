import { sessionId } from "./session";

/** Must match the runner's PROOF_CONTEXT (apps/runner/src/http/sessions.ts). */
export const PROOF_CONTEXT = "hilo-runner-proof:";

const encoder = new TextEncoder();

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * What the real runner answers: HMAC-SHA256 of the nonce, keyed with the SHA-256 of the session
 * token (the runner stores only that hash, ADR-0018).
 */
export async function expectedProof(session: string, nonce: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", encoder.encode(session));
  const key = await crypto.subtle.importKey("raw", hash, { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(PROOF_CONTEXT + nonce));
  return hex(new Uint8Array(signature));
}

/** "proven": the real runner. "ended": it no longer knows this session. Else: not the runner. */
export type ProofResult = "proven" | "ended" | "impostor";

/**
 * Asks whoever answers on the runner's address to prove it knows this tab's session, sending only
 * the session's public id. Anything else on that port (e.g. another user's program while the
 * runner restarts) fails, and then the editor sends neither the session nor a password.
 */
export async function runnerProvesSession(
  session: string,
  fetcher: typeof fetch = fetch,
): Promise<ProofResult> {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(32)));
  try {
    const response = await fetcher("/api/v1/hello", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nonce, session: sessionId(session) }),
    });
    if (response.status === 401) {
      return "ended";
    }
    if (!response.ok) {
      return "impostor";
    }
    const { proof } = (await response.json()) as { proof?: unknown };
    return typeof proof === "string" && proof === (await expectedProof(session, nonce))
      ? "proven"
      : "impostor";
  } catch {
    return "impostor";
  }
}
