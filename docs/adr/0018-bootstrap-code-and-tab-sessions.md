# 0018. One-time startup link and per-tab sessions

- Status: Accepted
- Date: 2026-12-05
- Amends: 0007, 0017 (replaces the long-lived runner token)

## Context

Until now the runner printed `…/#token=<token>`. The editor removed the fragment from the address
bar, but the browser had already put the full URL in its history, and the same token stayed valid
for every later start of the runner (finding I4 of the M4 security review). Anyone who could read
the history, a synced history included, could drive the runner until `runner.token` was deleted.
One token for every tab also meant one leak opened everything, with no way to end a single tab's
access.

## Decision

- **Startup link = one-time code.** The runner prints `…/#code=<64 hex>`. The code lives only in
  the runner's memory, is never written to disk, and is new on every start. The editor takes it
  from the fragment, removes it from the address bar, and exchanges it once at the public
  `POST /api/v1/session/claim` for a **session token**. A used code is dead, so what the history
  keeps is useless. After each use the runner prints a fresh link for the next tab.
- **No proof step before a claim.** The editor cannot check the runner before it has a secret in
  common with it. None is needed: a code lives only in the runner's memory, so if something else
  answers on the runner's port (the runner is down), the code it receives died with the runner.
- **Per-tab sessions.** A session token is `<32 hex id>.<64 hex secret>`, kept in that tab's
  `sessionStorage` only. The runner stores **only its SHA-256** with the id, creation and last-use
  times in `<dataDir>/sessions.json` (mode 0600), so sessions survive runner restarts (as with
  `tsx watch`) and the file does not hold anything that can be sent back. A session ends after
  **7 days without use**, when the tab disconnects ("Disconnect this tab"), or when `sessions.json` is
  deleted (all of them). At most 20 sessions exist; a new one ends the least recently used.
- **More tabs.** Besides the freshly printed link, a tab can ask
  `POST /api/v1/session/invite` for a one-time code valid for 2 minutes (to open another tab, and
  for tests and scripts). It needs a session, so it gives nothing a session did not already have,
  except persistence: so (after the M5 review) an invited session ends with the session that
  invited it, an invite never ends another session to make room, and "End other sessions" (with
  the vault password) ends every session but the asking tab's.
- **Proof of the runner** (ADR-0017) stays, keyed with the session: the editor sends
  `{ nonce, session: <id> }` to `/api/v1/hello` and checks HMAC-SHA256(SHA-256(session token),
  "hilo-runner-proof:" + nonce). The runner can compute it from what it stores; something else on
  the port cannot.
- **`runner.token` is deleted** on startup if it exists. Old `#token=` links are refused with a
  message that says to use the new link.
- **Tests and the E2E suite** get their first code through `HILO_LINK_FILE`: if set, the runner
  writes its current unused link there (0600) instead of only printing it. It is unset by default.

## Consequences

- A link copied from history, a screenshot or a shell scrollback after use opens nothing.
- Closing a tab loses its session: open the newest printed link, or "Open another tab" from a
  connected one (M6 UI). Duplicating a tab copies `sessionStorage`, so the duplicate shares the
  session; this is the browser's behavior and is acceptable.
- A stolen session token still works until it expires, is forgotten, or the user ends the other
  sessions with the vault password. What a session alone may
  do with money is limited separately (ADR-0019).
