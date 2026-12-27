import { RunnerRequestError } from "./client-error";

const KEY = "hilo:runner-session";
/** Earlier versions kept a long-lived token here; it no longer opens anything (ADR-0018). */
const LEGACY_KEY = "hilo:runner-token";
const SESSION = /^[0-9a-f]{32}\.[0-9a-f]{64}$/;

export const OLD_LINK =
  "That link is from an older version of the runner. Open the newest link the runner printed.";

let memory: string | undefined;
/** A code taken from the address bar, waiting to be exchanged once the runner is reachable. */
let pending: string | undefined;

/** Reads a one-time code from a printed link (`…#code=<64 hex>`) or from the bare code. */
export function codeFromText(text: string): string | undefined {
  const trimmed = text.trim();
  return (
    /(?:^|[#&])code=([0-9a-f]{64})(?:&|$)/.exec(trimmed)?.[1] ??
    /^([0-9a-f]{64})$/.exec(trimmed)?.[1]
  );
}

/**
 * Takes the one-time code from the link the runner printed and removes it from the address bar.
 * Returns "old" for a link of the earlier `#token=` kind, which is refused.
 */
export function takeCodeFromUrl(): "code" | "old" | undefined {
  const hash = window.location.hash;
  const code = codeFromText(hash);
  const old = /(?:^#|&)token=/.test(hash);
  if (code === undefined && !old) {
    return undefined;
  }
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  forget(LEGACY_KEY);
  pending = code;
  return code === undefined ? "old" : "code";
}

/** The code waiting to be exchanged, handed out once. */
export function takePendingCode(): string | undefined {
  const code = pending;
  pending = undefined;
  return code;
}

/** Exchanges a one-time code for this tab's session. Throws the runner's own message. */
export async function claimSession(code: string, fetcher: typeof fetch = fetch): Promise<void> {
  let response: Response;
  try {
    response = await fetcher("/api/v1/session/claim", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
    });
  } catch {
    throw new RunnerRequestError(0, "The runner is not reachable.");
  }
  const body = (await response.json().catch(() => ({}))) as { session?: unknown; error?: unknown };
  if (!response.ok || typeof body.session !== "string" || !SESSION.test(body.session)) {
    throw new RunnerRequestError(
      response.status,
      typeof body.error === "string" ? body.error : "The runner did not accept that link.",
    );
  }
  saveSession(body.session);
}

function saveSession(session: string): void {
  try {
    sessionStorage.setItem(KEY, session);
  } catch {
    memory = session;
  }
}

/** This tab's session token, if it has one. */
export function readSession(): string | undefined {
  try {
    const session = sessionStorage.getItem(KEY) ?? memory;
    return session !== undefined && SESSION.test(session) ? session : undefined;
  } catch {
    return memory;
  }
}

/** The public half of the session, which the runner's proof is keyed to. */
export function sessionId(session: string): string {
  return session.slice(0, 32);
}

function forget(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch {
    // Nothing stored.
  }
}

export function forgetSession(): void {
  memory = undefined;
  forget(KEY);
}
