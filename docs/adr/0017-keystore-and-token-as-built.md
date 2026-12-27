# 0017. Keystore and runner token, as built

- Status: Accepted
- Date: 2026-12-05
- Amends: 0007, 0008

## Context

Building Milestone 4 showed details that ADR-0007 and ADR-0008 left open or got slightly wrong:
a token that changes on every runner start breaks the open editor whenever the runner restarts
(for example under `tsx watch`), a corrupted vault and a wrong password were indistinguishable, and
"CORS opened for the dev origin" turned out to be unnecessary.

## Decision

- **Token:** created once and **reused across restarts** from `<dataDir>/runner.token` (mode 0600).
  Deleting the file rotates it. The threat it guards against (websites, other users) is the same
  whether it lives for one start or many; malware running as the user can read the file either
  way. The startup link is the only place it is printed.
- **The runner proves itself** before the editor sends the token: the editor posts a random nonce
  to the public `POST /api/v1/hello` and checks HMAC-SHA256(token, "hilo-runner-proof:" + nonce),
  on every connect and before any password or backup words. A program squatting on the runner's
  port (found by the M4 security review) learns nothing.
- **Host allow-list** also accepts `[::1]:<port>`. **No CORS headers** are ever sent: the editor
  reaches the runner through the Vite proxy (same origin), and the production build is served from
  the runner's own origin.
- **Vault file** is `keystore.dev.json` with `kind: "development"`, authenticated as part of the
  AAD. The plaintext is the 32 bytes of entropy, not the words. The password is NFKC-normalized and
  must have at least 12 characters.
- A **SHA-256 checksum** over the file's fields separates accidental damage ("the vault file is
  damaged") from a wrong password. It is not a security control; the GCM tag is.
- **One slow vault operation at a time** (create, unlock, reveal); others get `429`. Without this,
  concurrent requests raced the throttle (M4 review, M1).
- **New vault files never replace one:** unique temporary file, fsync, then a hard link to the final
  name, which fails if it exists.
- **Throttling:** after 5 wrong passwords, each attempt is refused for 30 s, doubling up to 32 min,
  reset on success.
- **Backup check:** 3 random positions out of 24. The words are returned only by "create" and by a
  password-protected "reveal", which starts a new check. Wallets stay closed until it passes.
- **Integrity of wallets:** the keystore itself checks, every time it opens a vault, that the saved
  addresses match its derivation, and stays locked otherwise (a swapped vault file). Only unlock
  opens a locked vault; reveal needs it unlocked (M4 review, M2).
- **Data folder on Windows:** `%LOCALAPPDATA%` instead of `%APPDATA%`, so the vault never follows a
  roaming profile to a server.
- The runner keeps only the account node (`m/44'/60'/0'/0`) in memory, never the root or the seed.

## Consequences

- An editor tab keeps working across runner restarts; rotating the token is a manual step.
- Errors say which of "wrong password", "damaged file" and "too many attempts" happened.
- The exact parameters live in `docs/SECURITY.md` §3, which the leak and vault tests back.
