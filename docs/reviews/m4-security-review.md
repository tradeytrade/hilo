# Milestone 4 — independent security review

An agent that had not seen the implementation reasoning reviewed `m4/runner-keystore` against
`main`, given only `docs/SECURITY.md` and the code (2026-12-05). Its report is below, unedited except
that the path of its local scratch folder was replaced by "outside the repository".
What was done about each finding is in [the response](#response) at the end.

---

## Security review: Milestone 4 (runner + keystore), `m4/runner-keystore` vs `main`

### Summary

The core design holds up. The runner only binds to loopback. Every route except health needs a 256-bit bearer token, compared in constant time. Host and Origin are checked against exact allow-lists, no CORS headers are sent, and WebSocket tickets are single-use. Logging is careful: the `req`/`err` serializers do override Fastify's defaults, and parser errors are replaced with fixed text. The crypto is standard composition (Node `scrypt` + AES-256-GCM with AAD, `@scure/bip39`/`bip32`), with no hand-rolled primitives. I found no path that sends the seed, entropy, xprv, private keys, password or token to logs, responses or the database.

The real problems are in the vault's state handling, and I reproduced both:

- Concurrent requests bypass the password throttle entirely.
- `POST /keystore/reveal` on a locked vault skips the swapped-vault check.

There is also a create race, and RPC URLs (which can carry API keys) leak into run events. The Vite proxy does not check `Host` on WebSocket upgrades, so one claim in SECURITY.md is inaccurate, although the Origin check and the ticket still block the attack. Several leak tests are weaker than SECURITY.md suggests. Throwaway probes were kept outside the repository. The existing runner security, server and keystore tests pass (129 tests).

---

### Findings

#### M1. Password throttling is bypassed by concurrent unlock or reveal requests (Medium, Verified)

- **Where:** `apps/runner/src/keystore/keystore.ts:245-272` (`#decrypt`). The throttle check is at 249-255; failures are counted at 262-268, only after `await decryptVault`.
- **What is wrong:** `#blockedUntil` is checked synchronously before the slow scrypt runs, but the failure counter only goes up after scrypt finishes. Every request that arrives before the first 5 failures complete passes the check.
- **Reproduced:** 40 concurrent `unlock` calls (39 wrong, 1 right) against one vault gave `{ wrong: 39, throttled: 0, ok: 1 }`. Only the next sequential attempt was throttled.
- **Scenario:** Anyone holding the token (for example a leaked token, see L5/I4) sends thousands of `/keystore/unlock` or `/keystore/reveal` requests in the roughly 0.3–1 s before the first scrypt finishes. All of them are evaluated. They can repeat this every time the penalty (up to 32 min) expires. The documented "5 tries, then 30 s doubling" becomes "unlimited guesses per window". It also floods the libuv threadpool (128 MiB per scrypt), which stalls DNS for RPC calls.
- **Fix:**
  - Serialize password attempts: allow one in flight, and answer 429 to the others.
  - Or count the attempt and set the provisional block before awaiting scrypt, and refund it on success.
  - Add a concurrency test.

#### M2. The swapped-vault check is skipped when `/keystore/reveal` opens a locked vault (Medium, Verified)

- **Where:** `apps/runner/src/keystore/keystore.ts:151-157` (`revealBackup` calls `#open` when locked) and `apps/runner/src/http/routes/keystore.ts:43-48` (no `wallets.verifyAgainstVault()`). Compare `unlock` at `routes/keystore.ts:27-35`.
- **What is wrong:** `revealBackup` unlocks the vault as a side effect, and leaves `backupVerified` as `true`. The address check only runs in the `unlock` and `verify` routes.
- **Reproduced:**
  1. Set up a vault and create a wallet, then lock.
  2. Replace `keystore.dev.json` with another vault that uses the same password.
  3. `unlock` correctly returns 409 "does not match the saved wallets".
  4. `reveal` with the same password returns 200, and the state is `unlocked`.
  5. `POST /wallets` returns 200 and derives index 1 from the foreign seed, next to index 0 from the old seed.
- **Scenario:** A data folder is restored from an old backup or another machine (the accidental case this control exists for). The vault is opened through reveal, and from then on wallets derive from a different seed than the stored addresses. In M5, signing by index would sign from addresses that are not the ones shown.
- **Fix:**
  - Move the address check into the `Keystore` (or a single `openVault` service) so it runs after every `#open`.
  - Or have `reveal` refuse when the vault is locked.
  - Add a test for both paths.

#### L1. Two concurrent `create` calls each produce a vault, and the second overwrites the first (Low, Verified)

- **Where:** `keystore.ts:123-141`. `existsSync` is checked at 124, then scrypt is awaited, then `writeFileSync(..., "wx")` and `renameSync` run at 136-137.
- **What is wrong:** This is a time-of-check/time-of-use race. The `wx` flag only guards the `.tmp` file, which the first call has already renamed away. `rename` then replaces the real vault.
- **Reproduced:** Both `create` calls were fulfilled. Afterwards, the first password gives `wrong-password` and only the second vault exists.
- **Scenario:** A double submit from two tabs, or a retried request. One response shows words for a vault that no longer exists. The backup check prevents silent loss, but the user is confused and may keep the wrong words.
- **Fix:**
  - Guard with an in-memory "creating" flag or mutex.
  - Create the final file with `link()`, or open it with `wx` on the final path, instead of a rename that overwrites.

#### L2. A leftover `.tmp` file blocks vault creation permanently, and the write is not fsynced (Low, Verified by reading)

- **Where:** `keystore.ts:135-137`.
- **What is wrong:** If the process dies between `writeFileSync` and `renameSync`, every later `create` fails with `EEXIST`. The user only sees a generic 500 ("Internal error. See the runner's console."), and the console shows `code: EEXIST` with no guidance. Neither the file nor the directory is fsynced before or after the rename. On power loss the user can end up with no vault (or an empty one) after being shown words, and M4 has no restore-from-words path.
- **Fix:**
  - Remove a stale temp file, or use a unique temp name.
  - `fsync` the file and the directory.
  - Map `EEXIST` to a readable message.

#### L3. RPC URLs, including API keys in the path, leak into run events, the WebSocket and responses (Low, Verified by trace)

- **Where:**
  - viem 2.58.8 `errors/request.ts:35` writes `URL: ${getUrl(url)}` into the message, and `getUrl` (`errors/utils.ts:31-40`) strips only `user:pass@`.
  - The engine wraps it: `packages/engine/src/errors.ts:63` uses `error.message`, and `run-graph.ts:294` emits `node:error`, which `create-context.ts:45-47` broadcasts.
  - `apps/runner/src/http/routes/wallets.ts:58` returns `error.message` from `fundOnFork`.
- **Scenario:** `SEPOLIA_RPC_URL=https://…/v2/<apikey>` is set. Once the startup chain-ID check has passed, a 429 or timeout during a `Get Balance` block sends the full URL, with the key, to every connected editor and its console. SECURITY.md §1 lists RPC URLs as `.env` secrets. `ChainClients.client()` deliberately hides the URL on the first check, but later errors do not.
- **Fix:**
  - Wrap viem errors in `ChainClients` (`balanceOf`, `tokenInfo`, `fundOnFork`) as a `ChainError` with a fixed message that names the network and env var.
  - Add an RPC URL with a sentinel key to the leak-test secret set.

#### L4. The Vite proxy does not check `Host` on WebSocket upgrades, so the documented DNS-rebinding guard is missing on that path (Low, Verified by probe)

- **Where:** `apps/editor/vite.config.ts:16-17` (`ws: true, changeOrigin: true`). In Vite 8.4.0, `dist/node/chunks/node.js:21490-21520` (the proxy's `upgrade` listener) has no `isHostAllowed` call; only the HMR socket at 25744-25747 checks the host.
- **Reproduced (Vite on 5199 → runner on 4399):**
  - An HTTP request with `Host: evil.example` gets 403 from Vite.
  - A WebSocket upgrade with `Host: evil.example` and no Origin is forwarded. The runner answers 401 (bad ticket), because `changeOrigin` rewrote Host to `127.0.0.1:4399`, so the runner's Host check passes too.
  - With `Origin: http://evil.example:5199` the runner answers 403.
- **Impact:** A rebinding page is still stopped by the runner's Origin check and by the ticket requirement. So this is a defense-in-depth gap, plus an inaccurate claim in SECURITY.md §2 ("Vite's own check is the guard on that hop").
- **Fix:**
  - Drop `changeOrigin`, and accept `127.0.0.1:5173`/`localhost:5173` as Hosts only when the request carries an allowed Origin.
  - Or add a `configure`/`bypass` hook in the proxy that rejects upgrades whose Host is not loopback.
  - Correct the doc either way.

#### L5. The editor never authenticates the runner, so a port-squatter run by another local user can capture the token and password (Low, Suspected, not reproduced)

- **Where:** `apps/editor/src/runner/client.ts:67-81` sends `Authorization: Bearer` (and the password, for unlock and reveal) to whatever answers on `/api`. `vite.config.ts:5` proxies to whatever listens on `127.0.0.1:4317`. `main.ts:45-47` prints a link to `127.0.0.1:5173`.
- **Scenario:** On a multi-user machine (POSIX, or Windows with fast user switching or RDP), another user binds 4317 while the runner is down. `tsx watch` restarts make this window recur. The open tab (whose token is in sessionStorage and is reused across restarts) then sends the token, and on "Unlock", the password, to the impostor. Squatting 5173 instead captures `#token=` from the printed link through page JavaScript. SECURITY.md says the token "keeps out … other users".
- **Fix:**
  - Have the runner prove it holds the token before the editor sends secrets, for example a challenge-response: an HMAC of a client nonce with the token on `/session`.
  - And/or rotate the token per start (see I4).
  - Longer term, use a Unix socket or named pipe with an ACL.

#### L6. An existing token file is trusted as-is, and the E2E data folder sits at a fixed path in shared tmp (Low, Verified)

- **Where:**
  - `apps/runner/src/http/auth.ts:12-23`: any valid-looking 64-hex token file is adopted. `mode: 0o600` only applies when the file is created, and ownership and permissions are never checked.
  - `apps/runner/src/data-dir.ts:21-24`: `mkdirSync` mode does not fix an existing folder.
  - `e2e/runner-data.ts:6`: `join(tmpdir(), "hilo-e2e-runner")`.
- **Reproduced:** A planted `runner.token` of `"a"×64` was adopted.
- **Scenario (POSIX):** Another user re-creates `/tmp/hilo-e2e-runner/runner.token` right after `playwright.config.ts:12-15` deletes the folder. The E2E runner then runs with a token the other user knows. This is test data only, but the same trust applies to any `HILO_DATA_DIR` in a shared location.
- **Fix:**
  - Use `mkdtemp` for E2E.
  - On POSIX, check that the data folder and token file are owned by the current user and are not group- or world-accessible, and refuse or repair otherwise.

#### L7. The leak tests do not cover several things SECURITY.md §5 claims (Low, Verified by reading)

- **Token and tickets** are only checked in logs (`leak.test.ts:291-297`). They are not in the `secretsOf` set, so responses, WebSocket messages, the database and other files are never scanned for them.
- **The process crash test is vacuous** (`leak.int.test.ts:126-134`). The words are written into a file's _content_, while the error message only contains the _path_ (`…/not-a-folder/sub`), so nothing secret could ever reach the crash output. The `uncaughtException`/`unhandledRejection` handlers are never driven with a message that contains a secret. Put the words in the path, or throw from a code path that has them in its message.
- **The scanner only detects runs of 3 consecutive words** (`secrets.ts:23-32`). A log line such as `{"answers":{"3":"…","9":"…","17":"…"}}` (non-adjacent backup-check answers) would pass. Add a check for single wordlist words in context, or for the answered positions.
- **Not tested at all:**
  - Concurrency: M1, L1.
  - `reveal` on a locked vault: M2.
  - WebSocket refusal paths inside the leak scan (bad, used or expired ticket; foreign Origin on the upgrade).
  - Bodies over 1 MiB, `text/plain` bodies.
  - RPC error messages: L3.
- **No browser-side leak check:**
  - that `#token=` is gone from `location` after load;
  - that the token is only in `sessionStorage`;
  - that the words are gone from the DOM after verification;
  - that nothing secret is stored in IndexedDB or localStorage.

#### I1. The full entropy (the root secret) stays in memory for as long as a backup check is pending (Informational, Verified by reading)

- **Where:** `keystore.ts:233-238` (`#pending.entropy`). It is cleared only by a successful verify or a lock.
- **What is wrong:** After "Show backup words", if the user closes the panel without verifying, the 32-byte entropy stays in memory until auto-lock. This contradicts SECURITY.md §3.1 and ADR-0017 ("never the root key or the seed").
- **Also:** `HDKey.derive` in `derivation.ts:32-34` leaves its intermediate hardened nodes (`m/44'`, `m/44'/60'`, `m/44'/60'/0'`) un-wiped.
- **Fix:**
  - Store a hash of the 3 expected words instead of the entropy.
  - Expire a pending check after a few minutes.
  - Derive step by step and wipe each intermediate node.

#### I2. Error responses do echo client input (Informational, Verified)

- **Where:** `errors.ts:53-55` puts ZodError paths, including record keys, in the response. `wallet-service.ts:50` puts the wallet ID in its message.
- **Reproduced:** `{"answers":{"abandon ability able":"x"}}` returns `Invalid request: check answers.abandon ability able.`
- **Impact:** The text only goes back to the client that sent it, and 4xx responses are not logged. But the SECURITY.md claim "Error responses never echo the request" is false.
- **Fix:** Name only the top-level field, and drop the ID from messages.

#### I3. `text/plain` bodies are parsed, not refused (Informational, Verified)

- **Where:** `server.ts:53-56` keeps Fastify's default `text/plain` parser. Such a body returns 400 "check body" instead of 415.
- **Impact:** None today, since every route needs the token and zod rejects strings. SECURITY.md says "Bodies must be JSON".
- **Fix:** `app.removeContentTypeParser("text/plain")`.

#### I4. The token is long-lived and probably stays in browser history (Informational, Suspected, browser-dependent)

- **Where:** `apps/editor/src/runner/token.ts:9-15`.
- **What is wrong:** `replaceState` cleans the address bar and the session-history entry. Browsers such as Chrome have usually already recorded the navigated URL, with its fragment, in global history and omnibox suggestions, and may sync it. Since ADR-0017, the token never rotates unless the file is deleted, and it is reprinted on every restart (terminal scrollback).
- **Fix:** Treat the link token as a one-time bootstrap: exchange it on first use for a per-tab session token, and invalidate the printed one.

#### I5. Smaller issues with defaults and configuration (Informational, Verified by reading)

- **Relative data folder:** `data-dir.ts:12,17` uses `??`, so an _empty_ `XDG_DATA_HOME` or `APPDATA` gives a relative `hilo` folder in the current directory. The XDG spec says to ignore empty or relative values.
- **Roaming profiles:** On Windows the default `%APPDATA%` (Roaming) can be copied to a domain server with roaming profiles. `%LOCALAPPDATA%` fits machine-bound secrets better.
- **Foreign `.env`:** `main.ts:10-16` loads `.env` from the cwd or `../../.env`, so starting the runner from another folder can pick up a foreign `.env` that sets `HILO_DATA_DIR` or RPC URLs.
- **`.gitignore` gap:** `.gitignore`'s `keystore*.json` does not match `keystore.dev.json.tmp`.

---

### Checked and found sound

- **Bind address:** loopback is enforced both at config load and again before `listen()`. Editor origins must be loopback, and Vite binds `127.0.0.1`.
- **Host and Origin checks:** exact-match lists for the port actually bound. `Origin: null` is refused. No CORS headers, so cross-origin preflights fail, and every non-health route (including 404s and OPTIONS) needs the token. Simple requests, form posts and `no-cors` fetches cannot carry `Authorization`.
- **Token:** 32 bytes from the CSPRNG, strict `^Bearer [0-9a-f]{64}$` format, `timingSafeEqual` over SHA-256 digests.
- **Tickets:** 192-bit, deleted on any redemption attempt, 30 s lifetime, checked after Host and Origin. A refused upgrade gets an HTTP answer and the socket is closed. The ticket is stripped from logged URLs, and Vite's WebSocket proxy error log does not print the URL.
- **Logging:**
  - Fastify merges our `req`/`err` serializers over its own (`logger-factory.js:97-100`, `logger-pino.js:32-34`).
  - Client errors are logged through the `err` serializer, so `rawPacket` is dropped.
  - Keystore routes log at warn level, 5xx errors are logged without their message, and `__proto__` bodies are rejected.
  - JSON parse errors never echo the body.
- **Crash output:** only the error kind, code and stack frames are printed.
- **Vault crypto:**
  - scrypt N=2^17, r=8, p=1 with a 32-byte salt.
  - AES-256-GCM with a fresh 96-bit IV (the vault is written once), and the 128-bit tag length is enforced via `authTagLength`.
  - The header is authenticated as AAD, and any decrypt failure maps to "wrong password".
  - KDF parameters cannot be silently downgraded (a different key fails).
  - Plaintext is the entropy only. The vault file is 0600 via a `wx` temp file plus rename.
- **Derivation:** BIP-44 `m/44'/60'/0'/0/i` with official vectors. `@scure/bip32`'s `privateKey` getter returns a copy, and both the copy and the node are wiped.
- **Mainnet:**
  - No mainnet RPC entries exist.
  - The chain ID is verified before first use (the fork is 31337).
  - Runs accept only `fork`/`testnet`, with a per-call network check.
  - `fundOnFork` requires an anvil client.
  - `HILO_ENABLE_MAINNET` must be exactly `"true"`, and today it is only reported.
- **Auto-lock:** only authenticated requests extend it. The editor does not poll, and the WebSocket does not touch it. The timer is `unref`'d, and the vault locks on SIGINT/SIGTERM.
- **Editor:**
  - The words live only in component state and are not in the DOM during the verify step.
  - The password is cleared after submit, and the word inputs have `autoComplete="off"`.
  - The token lives in `sessionStorage` and the fragment is removed.
  - Explorer links use `rel="noreferrer noopener"`.
  - There are no `dangerouslySetInnerHTML` sinks, and fragments are never sent in `Referer`.
- **The database** holds only public data, which the leak test confirms for the DB, its WAL and the data folder.

---

## Response

Every finding was fixed except I4, which needs a design change and is documented instead. Each fix
has a test. For L3 the leak test was also run against the old code, and it failed as it should (it
found the RPC key in the `fund-on-fork` response and on the WebSocket).

| Finding                         | What changed                                                                                                                                                                                                                                                                                                                                                                                                             | Test                                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| M1 throttle race                | The keystore runs one slow operation (create, unlock, reveal) at a time; others get `429` "busy"                                                                                                                                                                                                                                                                                                                         | `keystore.test.ts`: 40 concurrent unlocks → 1 checked, 39 busy; leak test sends concurrent unlocks                                  |
| M2 reveal skips the vault check | The address check moved into `Keystore`, after every open; reveal needs an unlocked vault; creating a vault while wallets of a missing one are saved is refused                                                                                                                                                                                                                                                          | `keystore.test.ts`: swapped vault refused by unlock and by reveal; orphaned wallets                                                 |
| L1 create race                  | Same lock, and the file is created with a hard link that fails if a vault exists                                                                                                                                                                                                                                                                                                                                         | Two keystores racing on one folder: one vault, the other gets "exists"                                                              |
| L2 temp file and fsync          | Unique temporary name, removed in all cases; file fsynced; folder fsynced on POSIX; `EEXIST` mapped to a readable error                                                                                                                                                                                                                                                                                                  | Same test checks no temporary file is left                                                                                          |
| L3 RPC URL in errors            | `ChainClients` rewords every RPC failure ("The RPC for … failed while …, check … in .env")                                                                                                                                                                                                                                                                                                                               | `chain-clients.test.ts` with a sentinel key; leak test runs balances, funding and a run against a fake failing RPC on every network |
| L4 Vite WS upgrade host         | The proxy's `bypass` refuses non-loopback hosts (404), which Vite applies to upgrades too                                                                                                                                                                                                                                                                                                                                | `loopback-host.test.ts`; probe: foreign-host upgrade now 404, before forwarded                                                      |
| L5 port squatter                | The editor makes the runner prove it holds the token (HMAC of a nonce, `POST /api/v1/hello`) before sending it, on every connect and before any password or words                                                                                                                                                                                                                                                        | `runner-proof.test.ts` (shared vector with `server.test.ts`): a squatter gets nothing                                               |
| L6 token and folder trust       | POSIX: refuse another user's data folder or token file, close the folder to 0700, replace a token others could read; E2E uses a fresh `mkdtemp` folder                                                                                                                                                                                                                                                                   | `data-dir.test.ts` (POSIX cases run on Linux CI)                                                                                    |
| L7 leak test gaps               | Token, tickets and the RPC key are scanned everywhere; backup answers `"9":"word"` are detected; WebSocket refusals, `text/plain` and oversized bodies, reveal while locked, concurrency and RPC errors are driven; the crash test now crashes with three words in the error's own message (with a control that a naive print leaks them); the vault E2E checks the page, `localStorage`, `sessionStorage` and IndexedDB | `leak.test.ts`, `leak.int.test.ts`, `secrets.test.ts`, `e2e/vault.spec.ts`                                                          |
| I1 entropy kept for the check   | A pending check keeps only its 3 expected words and expires after 10 minutes; derivation wipes every intermediate node                                                                                                                                                                                                                                                                                                   | `keystore.test.ts`: check expires                                                                                                   |
| I2 errors echo input            | Validation errors name only the top-level field; the wallet ID left the 404 message                                                                                                                                                                                                                                                                                                                                      | `server.test.ts`                                                                                                                    |
| I3 `text/plain` parsed          | Parser removed: `415`                                                                                                                                                                                                                                                                                                                                                                                                    | `server.test.ts`                                                                                                                    |
| I4 token in browser history     | **Not fixed in M4.** Documented in SECURITY.md (out of scope, with "delete `runner.token` to rotate"). A one-time link exchanged for a per-tab session is planned for M6                                                                                                                                                                                                                                                 | —                                                                                                                                   |
| I5 defaults                     | Empty or relative `LOCALAPPDATA`/`XDG_DATA_HOME` ignored; Windows default moved to `%LOCALAPPDATA%`; `.env` only from the repository root; `.gitignore` covers `keystore*.json.*`                                                                                                                                                                                                                                        | `data-dir.test.ts`                                                                                                                  |
