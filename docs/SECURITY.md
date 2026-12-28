# Hilo — Security

> Status: controls marked ✅ are implemented and tested. Mainnet is always available, for each network whose
> RPC is in `.env` (§3.10).
> Everything here is exercised on local forks, testnets and fake chains only.

Hilo is a personal tool that signs transactions with keys derived from your seed, and (with a grant
you approve) runs scripts on a schedule while you are away. Treat it like a hot wallet: keep only
what you can afford to lose on any key Hilo manages, and use the fork and testnets for learning.

## 1. Assets

| Asset                                     | Where it lives                                                                                |
| ----------------------------------------- | --------------------------------------------------------------------------------------------- |
| Seed (entropy)                            | `<dataDir>/keystore.dev.json`, encrypted (§3). Decrypted only in runner memory while unlocked |
| Private keys                              | Never stored. Derived in runner memory on demand and wiped after use                          |
| A schedule grant's key                    | Runner memory only, for one wallet, while the grant lasts (§3.6); wiped when it ends          |
| Startup code                              | Runner memory only; printed in the startup link; works once                                   |
| Session tokens                            | Each editor tab's `sessionStorage`; the runner keeps only their SHA-256 in `sessions.json`    |
| Vault password                            | Nowhere. Typed by you, used to derive a key, then dropped                                     |
| Funds on chain                            | Wallets derived from the seed                                                                 |
| Wallets (public), scripts, runs, settings | `<dataDir>/hilo.db` (no secrets)                                                              |
| RPC URLs, Telegram bot token              | `.env` (git-ignored)                                                                          |

`<dataDir>` is the per-user app data folder: `%LOCALAPPDATA%\Hilo` on Windows (local, so it never
travels with a roaming profile), `~/Library/Application Support/Hilo` on macOS,
`$XDG_DATA_HOME/hilo` or `~/.local/share/hilo` on Linux (empty or relative variables are ignored).
It is never inside the repository. `HILO_DATA_DIR` overrides it (tests use fresh `mkdtemp` folders).
On POSIX the runner refuses a data folder that another user owns, closes it to mode 0700, and
ignores a `sessions.json` that others could change (all sessions end).

## 2. Threat model

### In scope

| Threat                                                                                  | Controls                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A website in your browser calls the runner (CSRF)                                       | ✅ Every route except health, hello and claim needs `Authorization: Bearer <session>`, which a cross-site page cannot read or send. ✅ A present `Origin` must be the editor's or the runner's own. ✅ Bodies must be JSON (no form posts)                                                                                                                                                                                                                                                                                                     |
| DNS rebinding (a website's name resolving to 127.0.0.1)                                 | ✅ The runner checks `Host` is `127.0.0.1`, `localhost` or `[::1]` with its own port. ✅ In development the Vite proxy rewrites `Host`, so the original is checked before it: Vite answers 403 to plain requests for other hosts, and the proxy's own loopback check answers 404 to WebSocket upgrades for them (Vite does not check those; found by the review)                                                                                                                                                                               |
| Another local process calls the runner                                                  | ✅ It needs a session. Sessions exist only in editor tabs; the runner stores their hashes. ✅ A program squatting on the runner's port (e.g. another user's, while the runner restarts) gets neither a session nor a password: the editor first makes the runner prove it holds the session (HMAC of a random nonce, `POST /api/v1/hello`), on every connect and again before sending a password or backup words. A startup code it might receive died with the runner that printed it. A process running as the same user: see "Out of scope" |
| Another device on the network                                                           | ✅ The runner refuses to bind anything but `127.0.0.1`/`::1` (checked at config load and again before `listen()`). ✅ Editor origins must be loopback. ✅ Vite binds `127.0.0.1`                                                                                                                                                                                                                                                                                                                                                               |
| WebSocket hijacking                                                                     | ✅ Single-use, 30-second tickets, obtained with a session. ✅ Same `Host`/`Origin` checks. A refused upgrade is answered and closed. The socket ignores anything an editor sends                                                                                                                                                                                                                                                                                                                                                               |
| Key material in logs, responses, WebSocket messages, errors, crash output, the database | ✅ The keystore exposes only status, derive-address and (M5) sign. ✅ Logs carry method and path only, redact secret field names, and never print error messages of unknown errors. ✅ Error responses never echo request content: JSON parser messages (which quote bodies) are replaced, validation errors name only the top-level field, and messages carry no IDs. ✅ RPC errors are reworded: viem's quote the RPC URL, which may hold an API key. ✅ Crash output prints the error kind and stack frames only. ✅ Leak tests (§5)        |
| Brute force of the vault password through the API                                       | ✅ One password attempt at a time: concurrent ones are refused (429), so the throttle cannot be raced. ✅ After 5 wrong passwords, each attempt is refused for 30 s, doubling up to 32 min. ✅ scrypt makes each guess slow anyway                                                                                                                                                                                                                                                                                                             |
| A swapped vault file (e.g. from another machine)                                        | ✅ Every time the vault is opened, the saved wallet addresses must match its derivation, or it stays locked. Only unlock opens a locked vault (reveal needs it unlocked). A new vault cannot be created while wallets of a missing one are saved                                                                                                                                                                                                                                                                                               |
| A corrupted vault file                                                                  | ✅ Detected by a checksum and the AES-GCM tag, reported as damage, not as a wrong password                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Secrets committed to git                                                                | ✅ `.gitignore` covers `.env*`, `*.db*`, `keystore*.json`, `runner.token`, `sessions.json`. ✅ The vault is outside the repo                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Accidental mainnet use                                                                  | ✅ A first-time user starts in Simulation, and a network needs its own RPC in `.env`. ✅ Mainnet has a vault, words and a password of its own; no wallet works on both sides (§3.4). ✅ The pipeline refuses a network it may not write to at its first stage (§3.5). ✅ The editor marks mainnet in red: mode, network, run button, console lines and dialogs                                                                                                                                                                                 |
| A misconfigured RPC (e.g. a mainnet URL as the fork)                                    | ✅ Each RPC must answer with the expected chain ID before it is used                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| A wrong contract address (e.g. a fake router)                                           | ✅ Uniswap addresses only from Uniswap's official pages, in typed config with their source; bytecode verified before first use, and swaps refused where any is missing (ADR-0020)                                                                                                                                                                                                                                                                                                                                                              |
| Signed fork transactions replayed on a real network                                     | ✅ The fork runs as chain 31337 and production chain IDs are refused (ADR-0010)                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Double-send after a crash                                                               | ✅ Write-ahead journal (runs and steps). ✅ The signed bytes are journaled before they are broadcast; a resumed step finds them by (run, step, position) and waits for that transaction, re-sending the same bytes if the node forgot them. It never signs again (ADR-0009; anvil test with a crash before and after the node got the bytes)                                                                                                                                                                                                   |
| Stuck or doomed transaction                                                             | ✅ Speed up and Cancel at the same nonce, each re-simulated, re-checked against the limits and re-confirmed; only the newest replacement is ever re-sent (ADR-0013; anvil tests with manual mining)                                                                                                                                                                                                                                                                                                                                            |
| Malicious tokens, unlimited approvals                                                   | ✅ Approvals are for the exact amount; an unlimited one needs the vault password. ✅ Revoke approvals lists what Hilo approved and sets it to 0. ✅ Every swap is simulated first, so a honeypot's sell is refused before it is sent (fork tests with a taxed and a honeypot token). ✅ The Token Safety Check buys, moves and sells the token on a throwaway fork before a script trusts it (§3.8)                                                                                                                                            |
| A stolen session approves transactions                                                  | ✅ Within the spending limits a session can approve a fork or testnet transaction it was shown. Above a limit, for a token without a limit, for an unlimited approval, and to change a limit, the runner also needs the vault password, which a session never holds (ADR-0019)                                                                                                                                                                                                                                                                 |
| A code path that signs without a confirmation                                           | ✅ The keystore signs only with an authorization that only the confirmation broker issues, for exactly the fields approved, once. It checks this without calling the object it is given. ✅ A source test fails if any other file signs, broadcasts, touches a key or issues an authorization                                                                                                                                                                                                                                                  |
| An approval of something other than what was shown                                      | ✅ The dialog sends back the digest of the fields it showed; any difference (amount, recipient, fees, data, nonce for replacements) is refused, and the question stays open                                                                                                                                                                                                                                                                                                                                                                    |
| Malicious or corrupted script JSON                                                      | ✅ zod validation and migrations on every load, in the editor and in the runner. ✅ No `eval`/`new Function` (ESLint)                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Runaway scripts                                                                         | ✅ No exec cycles and a step budget. ✅ Spending limits per wallet and token, per transaction and per 24 hours. ✅ A kill switch: one click (or `POST /api/v1/kill-switch`) stops every run, pauses every rule and schedule, and blocks new runs until the vault password resets it (§3.7)                                                                                                                                                                                                                                                     |
| A script signing while you are away (schedules)                                         | ✅ Only with a grant you approve with the vault password, for one script (pinned by its behavior hash), one wallet and one network, with budgets per token, allowed recipients and an expiry of at most 30 days (§3.6). ✅ Anything outside it is refused, never asked: a scheduled run cannot step up. ✅ The global limits still apply on top                                                                                                                                                                                                |
| A stolen session schedules a script or raises a limit                                   | ✅ Creating, renewing or resuming a grant or a rule, changing or removing a limit, and resetting the kill switch all need the vault password. A session alone can pause or delete a schedule or a rule, and press the kill switch                                                                                                                                                                                                                                                                                                              |
| A scheduled script edited (or replaced) after it was granted                            | ✅ The grant is bound to the script's behavior hash: any change to its blocks, settings or wires pauses the schedule and ends the grant. Moving blocks or editing comments does not                                                                                                                                                                                                                                                                                                                                                            |
| Missed or doubled scheduled runs (sleep, restart, a slow run)                           | ✅ After a pause the scheduler runs once for the latest due time and reports the rest as missed; a run still going counts the next one as missed. ✅ A restart pauses every schedule and rule: their keys are gone, so they need the password again                                                                                                                                                                                                                                                                                            |
| A Telegram bot token in logs or errors                                                  | ✅ It lives only in `.env`; it must look like a bot token, is sent only to api.telegram.org, and never appears in errors, logs or responses (tested)                                                                                                                                                                                                                                                                                                                                                                                           |

### Out of scope (not protected)

- **Malware running as your user.** It can read the browser's session storage, talk to the runner,
  read process memory while the vault is unlocked, and log your keystrokes. Sessions keep out
  websites and other users, not your own account. What a session alone can do with money is
  limited (ADR-0019): above-limit sends and limit changes need the vault password. With "No limits"
  on mainnet there is no such line: whoever holds a session can send while that vault is unlocked.
- Physical access to an unlocked machine.
- **Memory forensics.** JavaScript strings cannot be wiped. The password and the words (when shown)
  pass through strings; key bytes are kept in `Uint8Array`s and zeroed after use, best effort.
- Browser extensions with access to the editor page: they can read what the page shows, including
  the words during backup, and the session in `sessionStorage`.
- **Another program on the editor's port (5173)** while it is not running can read the link's
  code from the page it serves and claim it first. You then see "This link was already used"; the
  runner has printed a new link. Start the editor before opening the link.
- RPC providers lying about chain state, bugs in third-party contracts, and supply-chain attacks
  on dependencies (mitigated by the lockfile, pnpm's blocked install scripts, and audited crypto
  libraries).

## 3. Key handling

### 3.1 Seed and derivation

| Item         | Choice                                                                                                                                                                                                                                                                                                       |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Mnemonic     | BIP-39, English wordlist, 24 words from 32 bytes of `crypto.randomBytes` (OS CSPRNG)                                                                                                                                                                                                                         |
| Libraries    | `@scure/bip39` and `@scure/bip32` (audited; what viem uses), `@noble/curves` for secp256k1                                                                                                                                                                                                                   |
| Seed         | BIP-39 PBKDF2-HMAC-SHA512, 2048 rounds, no passphrase                                                                                                                                                                                                                                                        |
| Path         | BIP-44 `m/44'/60'/0'/0/i` (Ethereum, account 0, external chain)                                                                                                                                                                                                                                              |
| Verification | ✅ All official BIP-39 vectors (trezor/python-mnemonic, 24 English) and BIP-32 vectors 1–5 (bitcoin/bips) pass, with their source URL and SHA-256 recorded next to them. ✅ The first ten addresses of the Hardhat/Anvil test mnemonic match anvil's own `eth_accounts` (an independent Rust implementation) |

The runner keeps only the account node (`m/44'/60'/0'/0`) while unlocked, never the root key or the
seed. It derives one level at a time and wipes each intermediate node. A private key is derived for
one use and wiped (both the derived node and the copy handed out). The entropy is wiped right after
use; a pending backup check keeps only its 3 expected words, for at most 10 minutes.

### 3.2 Vault encryption (`keystore.dev.json`)

| Field           | Value                                                                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Plaintext       | The 32 bytes of entropy (not the words)                                                                                                                                                                                  |
| KDF             | scrypt, **N = 2^17 (131072), r = 8, p = 1**, 32-byte key, 32-byte random salt. 128 MiB and roughly 0.3–1 s per attempt. Matches the OWASP minimum for scrypt                                                             |
| Password        | Normalized to NFKC; at least 12 characters **and** a zxcvbn score of at least 3 (`@zxcvbn-ts`, English + common dictionaries, plus Hilo's own words). The runner decides; the editor shows the same verdict while typing |
| Cipher          | **AES-256-GCM**, 96-bit random IV, 128-bit tag                                                                                                                                                                           |
| Additional data | The JSON header (`format`, `version`, `kind`, `kdf`, `cipher`), so no parameter can be changed without failing authentication                                                                                            |
| Checksum        | SHA-256 of the file's fields. Not a security control: it tells accidental damage apart from a wrong password                                                                                                             |
| Implementation  | Node's `crypto` module (OpenSSL): `scrypt`, `createCipheriv`, `createDecipheriv`. Hilo composes these standard primitives; it implements no cryptography itself                                                          |
| Write           | To a uniquely named temporary file (mode 0600, flushed with fsync), then hard-linked to the final name, which fails if a vault exists, so one is never replaced; the folder is fsynced too (POSIX)                       |

Example (values shortened):

```json
{
  "format": "hilo-vault",
  "version": 1,
  "kind": "development",
  "kdf": { "name": "scrypt", "N": 131072, "r": 8, "p": 1, "salt": "base64…" },
  "cipher": { "name": "aes-256-gcm", "iv": "base64…" },
  "ciphertext": "base64…",
  "tag": "base64…",
  "checksum": "hex…"
}
```

### 3.3 Sessions and the backup

- **Unlock** with the password. The vault locks after **15 minutes** without an authenticated
  request (`HILO_AUTO_LOCK_MINUTES`, 1–240), when you press Lock, and when the runner stops.
  Connected editors are told at once over the WebSocket. ✅ tested with fake timers.
- **Backup:** the 24 words are returned **once**, in the response that creates the vault. The
  wallets stay closed until you type back 3 random words. ✅ The words are never sent again unless
  you re-enter the password ("Show backup words", unlocked vault only), which starts a new check.
  An unanswered check expires after 10 minutes. In the editor the words live only in one
  component's local state, nothing else is shown beside them, and they are dropped when the check
  succeeds (✅ E2E: not in the page, `localStorage`, `sessionStorage` or IndexedDB afterwards).
- **No copying:** there is no copy button for the words, and the list refuses copy, cut and the
  context menu and cannot be selected (✅ component test). Windows clipboard history and cloud
  clipboard sync would otherwise keep them. Wallet addresses can still be copied.
- **Restore from words:** if `keystore.dev.json` is lost but saved wallets remain, "Restore from 24
  words" rebuilds it with a new password. The words must be 24 valid BIP-39 words **and** derive
  every saved wallet; anything else is refused and nothing is written (✅ keystore + route tests,
  including someone else's valid words). It never replaces an existing vault. Typing all 24 words
  counts as a verified backup.
- **Wrong password:** a clean `401 Wrong password.`, with no detail, and throttling (§2).
- **One vault operation at a time:** create, unlock and reveal are refused with `429` while
  another one runs.

### 3.4 Two vaults (ADR-0028)

There are two vaults, each with its own file, 24 words and password: `development`, for forks and
testnets, and `mainnet`. A vault's kind is part of what its encryption authenticates, so one file
cannot stand in for the other. Every wallet belongs to one vault and signs only for that vault's
networks; the keystore checks this itself, before it touches a key.

The mainnet vault exists only if you make it. It refuses the development vault's password and its
words, and locks itself sooner. Resetting the development vault never touches it.

Removing a development wallet reads mainnet too, on purpose (ADR-0025): before a wallet is removed,
`MainnetReader` (`packages/chain/src/mainnet-reader.ts`) reads its coin and token balances there,
because a development wallet has the same address on mainnet. It has only read methods (a test lists them),
uses its own clients rather than the chain registry's, proves each RPC's chain ID or genesis hash
before use, and never quotes an RPC URL in an error.

### 3.5 Signing (M5)

One path leads from a script to a signature: the pre-flight pipeline (`apps/runner/src/tx/`).

0. **Describe**: the capability reads every token's symbol and decimals from the chain and refuses
   a script whose description differs, or a token of another network. The dialog is built from
   what the chain says, with each token's contract (and the router, for swaps).
1. **Validate**: the network must be one the pipeline may write to (mainnet: §3.10); the address must be
   valid; the kill switch must be off; every native amount sent must be counted toward the limits.
2. **Simulate**: `eth_call` of the exact transaction. A revert stops here, with its reason.
3. **Gas and balance**: estimate + 20 %, current fees, and the balance must cover value + gas × max fee.
4. **Limits**: per transaction and per rolling 24 hours, per wallet and token, from the spend ledger.
   Defaults: 1 ETH per transaction and 5 ETH per day; a token without a limit always steps up.
   Checked again under the wallet's nonce lock right before signing: if transactions approved
   meanwhile used up the limit, a click is no longer enough and nothing is signed.
5. **Confirm**: the editor shows every field; the runner issues a one-use `Authorization` bound to the
   SHA-256 of chain, from, to, value, data, gas and fees (and the nonce, for replacements). Step-up
   also needs the vault password, checked by the keystore with the unlock throttle.
6. **Sign**: under the wallet's nonce lock; the kill switch and the run's stop are checked again just
   before. The keystore refuses anything but a fresh authorization for the same fields, and anything
   the digest does not cover (no `to`, another transaction type, an access list); only then does it
   touch the key (a `Uint8Array`, wiped after use; the signer matches viem's byte for byte). Only the
   confirmation broker can mint an authorization (module-private, and ESLint restricts the import).
7. **Journal** the signed bytes (durable), then **broadcast**, then wait for the **receipt** of the
   transaction or of a replacement. A node's refusal of the **first** send frees the nonce; no
   answer is not a refusal, and a later re-send is never taken as one (the first may have landed).
   "Replaced" needs three looks in a row that find the nonce used and no receipt of ours, since
   public RPCs balance requests over nodes that lag each other.

What leaves the wallet is recorded in the spend ledger when signed, and so is an approval's amount
(the spender can take it), except the swap's own exact approval of the router, which the swap
counts. A transaction the network refused, or a family that ended in a Cancel, stops counting; one
that reverted still counts. A refused transaction cannot be sped up or cancelled, and a replacement
never competes with another of our transactions at the same nonce.

Decisions: the kill switch stops new signatures but not the re-sending of bytes already signed and
journaled (they may already be in a mempool, and abandoning them would leave a nonce gap). The
simulation shown in the dialog is repeated right before signing on Solana and on every mainnet: if
the chain changed meanwhile, nothing is signed. On EVM forks and testnets it is not: the transaction
reverts and costs only its fee.

### 3.6 Signing without asking: schedule grants and rules (ADR-0019, ADR-0028)

A scheduled run has no one to confirm it, so it signs only within a **grant** approved in advance:

- Created (or renewed) with the vault password, for the script **as the editor shows it**: the
  editor sends it, and the runner refuses if the saved one differs (M6 review R1). Granting again
  needs the script open. A grant covers **one script** (pinned by `behaviorHash`: its
  settings, variables, blocks with their config and literals, and wires; positions and comments
  excluded), **one wallet** and **one network**. On mainnet it takes the mainnet password and one of
  its wallets.
- **Budgets per token**, per transaction and in total; the most a transaction can pay for gas counts
  toward the native total. The global spending limits apply on top, and anything above them is
  refused. On mainnet, a budget above the limit per transaction is refused when the grant is made.
- **Recipients**: the listed addresses and, if chosen, your own wallets. Swaps only through the
  verified Uniswap router, and only if allowed; approvals only to that router for at most the
  per-transaction budget. Any other call is refused. The calldata is decoded: a transfer's amount
  and a swap's amount in must be what the transaction declares, and a swap must pay out to the
  grant's wallet.
- **On Solana** (ADR-0022 §7): budgets are per mint, and the network fee and account rent count toward
  the SOL total. A transfer's instructions are decoded like calldata. Jupiter's routes are not:
  a swap may contain only the instructions a swap needs, and is refused if the simulated balance
  changes take more from the wallet, or bring in less, than it declared.
- **Expiry**: 24 hours by default (12 on mainnet), 30 days at most. Hilo warns before it.
- The wallet's key is decrypted once, when the grant is created, and held **in runner memory only**,
  for that wallet. It is wiped on expiry, revocation, pause or deletion of the schedule, a change to
  the script, a manual lock of the vault, the kill switch, or a restart. After a pause, a manual lock,
  the kill switch or a restart, the vault password **resumes** the grant with the same expiry and what
  is left of its budget: the database keeps what it spent, never the key.
- The pipeline is the same (§3.5). At the confirm stage a scheduled run gets a one-use
  authorization of level `granted`, naming the grant, only if the grant allows the exact
  transaction; the budget is charged under the wallet's nonce lock. A step-up is never asked of a
  scheduled run; it is refused, and the schedule reports why.
- Auto-lock does not end grants (that is their purpose); a manual lock does.
- An On Balance Change schedule runs at most 6 times an hour (anyone can send to a wallet), and
  takes a new baseline only from two equal reads. A schedule whose runs fail 3 times in a row
  pauses, with one message when it starts failing and one when it pauses.

**Rules** (Settings → Auto-signing) let a run sign without the dialog, whoever started it:

- Making, editing, renewing or resuming one takes the password of its vault. Pausing and deleting do
  not. A rule belongs to one vault and never signs with the other's wallets.
- A rule names networks, wallets, actions, tokens with amounts (per transaction, per 24 hours, in
  total), recipients and scripts. The transaction is decoded, and **every** field has to match what its
  bytes do; anything else gets the usual dialog, or a refusal in a scheduled run.
- Unless it allows any token, its list covers what a swap **buys** as well as what leaves the wallet. A
  token listed as only bought never leaves under that rule.
- The order does not change: simulation first (a failed one is never signed), then the spending limits,
  which still apply unless the rule was told to replace them, then the rule. It authorizes that one
  transaction, once, and what it spends is counted before signing, under the wallet's nonce lock.
- An unlimited approval, a limit, a rule, the kill switch and the recovery words are never covered.
- It lasts 7 days at most, or 30 if it names one wallet, one network, its actions, and every amount of
  each token that may leave.
- **"Auto-approve everything"** is off until you turn it on, for one vault. On mainnet it suggests $100 in any
  24 hours across all wallets and networks; you can change or remove that. With the cap, a transaction
  whose value is unknown is not signed. Turning it off and on, renewing it or a restart do not reset
  what it counted.
- Keys are held like a grant's: in memory, only while the rule is active, wiped by the same events, and
  one wallet's when it is removed from Hilo.
- **A stop wins over a start.** A pause, a deletion, a manual lock or the kill switch while a password is being
  checked leaves the rule, the schedule or the vault off. Editing a rule also stops what it had matched but
  not signed yet ([review](reviews/m8-auto-signing-review.md)).
- While a rule is active, whoever holds a session of the editor can run a script it covers, without the
  password. Naming a script does not change that unless the rule is **pinned** to its current version (the default):
  the runner knows an unpinned script by its ID only. The rule's amounts are the most it can cost.

### 3.7 Kill switch

The **Kill switch** button (or `POST /api/v1/kill-switch`, session only, so it is one click from any
tab) stops every run at once, pauses every rule and schedule and wipes their keys, refuses new runs (409) and new
signatures, and sends a Telegram message if set up. It is persisted: it is still on after a
restart. Only the vault password resets it (`POST /api/v1/kill-switch/reset`). Bytes already signed
and journaled may still be re-sent (§3.5).

### 3.8 Token Safety Check (ADR-0021)

The check runs on a **throwaway anvil** that forks the run's network, never on the network itself:
an impersonated random address buys the token with 0.01 ETH, sends a tenth of it to another address
and sells the rest back through Uniswap, measuring buy, transfer and sell taxes. It also reads pool
liquidity, the owner, owner-only powers (mint, pause, blacklist, fee setters) and proxy slots. A
token that cannot be sold scores 100. A check that cannot finish (timeout, no pool, an RPC failure)
is an error, never a pass. The fork's RPC URL is scrubbed from every message.

Only **blocking** findings send the block through No: it cannot be bought or sold, its pool holds
almost nothing, or a tax is above the block's limit. **Admin controls** (owner, upgradeable proxy,
mint, pause, blacklist) are shown as warnings, because regulated stablecoins have them; ticking
"Treat admin controls as blocking" makes them block too (ADR-0021, amendment).

### 3.9 Notifications

Telegram messages go only to the chat in `.env`. Each Notify step sends once, even when a run
resumes (it is marked before sending). Messages are plain text; they never carry keys, words,
passwords or RPC URLs.

### 3.10 Sending on mainnet (ADR-0028)

Mainnet is a mode like the others (the owner, 2026-12-28): there is no switch. A network can be used once
its RPC is in `.env`; without it, the pipelines refuse a write at their first stage and the editor names the
setting to add. Nothing signs while the mainnet vault is locked: **Lock** is in the top bar while it is
open, and it locks itself after 5 minutes without activity.

A mainnet transaction asks once, in the same dialog as on a testnet, with its network in red. On top of
§3.5:

- **A provider RPC of yours** for each network. A public one is used for reading only.
- **The limits you chose** with the vault: _Careful_ (0.01 ETH per transaction, 0.05 ETH in 24 hours, the
  password above 0.002 ETH), _Normal_ (0.1 and 0.5 ETH, the password above 0.1 ETH) or _No limits_ (never
  the password). Other coins have about the same value. Changing them takes the mainnet password. Each limit
  counts per wallet and per network.
- **Exact approvals only:** unlimited ones are refused.
- **A second simulation** right before signing: if the chain changed meanwhile, nothing is signed.
- **A protected RPC**, if you set one, is the only place a transaction is sent to. On networks with a public
  mempool, the dialog says which of the two it uses.
- **Off for now:** Create Token, Mint To, Revoke Authority, Graduate Token and Bundle.

How it was checked: the owner confirmed a first real transfer on Base mainnet. The whole path runs on a
local fork of every mainnet in CI
(`mainnet-path.int.test.ts`, `mainnet-solana.int.test.ts`), and a short
[internal review](reviews/m8-mainnet-review.md) covered it. The report also lists **what forks cannot
prove**. No automated test ever sends on mainnet.

## 4. The local API

- **Startup link (ADR-0018):** the runner prints `http://127.0.0.1:5173/#code=…`, a 32-byte code
  that lives only in its memory, is new on every start and **works once**. The fragment is never
  sent to a server. The editor removes it from the address bar and exchanges it at the public
  `POST /api/v1/session/claim` for a session; then the runner prints a fresh link for the next tab.
  A link found later in browser history, a screenshot or scrollback opens nothing (✅ route, process
  and E2E tests). Old `#token=` links are refused, and a leftover `runner.token` is deleted.
- **Sessions:** `<32 hex id>.<64 hex secret>`, one per tab, in that tab's `sessionStorage`. The
  runner stores only the SHA-256 (`sessions.json`, 0600) and compares in constant time. A session
  ends after 7 days without use, with "Disconnect this tab" (`DELETE /api/v1/session`), or when
  `sessions.json` is deleted (all of them). At most 20 exist. A connected tab may ask
  `POST /api/v1/session/invite` for one more code, valid for 2 minutes; the session it creates ends
  with the one that invited it, and an invite never pushes another session out (only the printed
  link does, ending the least recently used). "End other sessions" (`POST
/api/v1/session/end-others`, with the vault password) ends every session but the asking tab's.
- **The runner proves itself first:** before sending its session, the editor posts a random nonce
  and the session's public id to `/api/v1/hello` and checks the answer,
  HMAC-SHA256(SHA-256(session), `hilo-runner-proof:` + nonce), with Web Crypto. It does this on
  every connect and again before sending a password or backup words. Something else on the
  runner's port learns nothing.
- **Checks on every request, in order:** `Host` (loopback name and the runner's port), `Origin`
  (if present: the editor's configured origins or the runner's own), then the session, or for the
  WebSocket a ticket. Only `GET /api/v1/health` (version),
  `POST /api/v1/hello` (the proof above) and `POST /api/v1/session/claim` (needs a live code) are
  public.
- **Bodies:** JSON only (`415` otherwise, `text/plain` included), at most 1 MiB.
- **No CORS headers** are sent, so browsers never expose responses to other origins.

## 5. Leak tests

| Test                                        | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/runner/src/security/leak.test.ts`     | Drives **every route** (it fails if a route was not exercised), with valid and invalid requests: wrong passwords, concurrent unlocks, reveal while locked, malformed, `text/plain` and oversized bodies containing the password, wrong backup words, foreign hosts and origins, refused WebSockets (used, made-up and foreign-origin tickets), unknown routes, and RPC failures on every network through a fake RPC whose URLs hold a sentinel API key (balances, funding, and a run). M5: a step-up confirmation answered without, with a wrong, and with the right password; limit changes with a wrong and the right password; transactions, approvals, revoke, Speed up, Cancel and resume. M6: limit removal, the kill switch (press, reset with a wrong and the right password), notifications, and schedules (create with a wrong and the right password, list, pause, resume, delete). Then scans the logs (at trace level), every response, every WebSocket message, the database and its WAL (as text and raw bytes) and the vault file |
| `apps/runner/src/security/leak.int.test.ts` | Starts the **real runner process**, runs the same flows over HTTP, and scans its stdout and stderr. Makes it crash on startup with an error whose own message quotes three of the words, checks that printing that error naively would leak them, and scans the crash output                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `e2e/vault.spec.ts`                         | In the browser: after the backup check, no words in the page, `localStorage`, `sessionStorage` or IndexedDB; the session only in `sessionStorage`, the code gone from the address bar, and no 64-hex secret in `localStorage` or IndexedDB. `smoke.spec.ts`: a used link opens nothing in a second tab                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps/runner/src/tx/write-paths.test.ts`    | Reads the source: only the pipeline signs and broadcasts, only the keystore touches a key, only the broker issues authorizations, and the keystore checks the authorization before the key                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `apps/runner/src/security/secrets.test.ts`  | Positive controls: the scanner must find every form of every secret                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

They look for: the 24-word phrase, every run of 3 consecutive words (spaced and as JSON), each word
next to its position as a backup answer (`"9":"word"`), the entropy and seed (hex, base64, raw
bytes), the account `xprv`, the private keys of the first wallets (hex, base64, raw bytes), the
password (all of this for both vaults), every startup and invited code (outside the response that issued it;
the process test
allows them only in the printed link lines), every session token and its secret (outside the claim
response; never in `sessions.json`), every WebSocket ticket (outside the response that issued it)
and the RPC API key. The only responses allowed to contain words are
the create and reveal responses, and those may contain nothing else secret.

## 6. Rules for contributors (and AI sessions)

1. Never run anything against mainnet. Never use or ask for real private keys.
2. Never log, serialize, or return keys or the seed. Log error kinds, not messages, unless the error
   is one of ours. Extend the leak tests when adding a route; they fail if you forget.
3. Every on-chain write goes through `TxPipeline` (§3.5): validation → simulation → gas → limits →
   confirmation → sign → journal → broadcast → receipt. Nodes never get a raw signer. A new signing
   or sending call elsewhere fails `write-paths.test.ts`; do not widen its list without a review.
4. No `eval`, `new Function`, or dynamic import of user content.
5. Don't hardcode contract addresses from memory. Take them from official deployment docs, record
   the source, and verify that code exists at each address on startup.
6. Zustand selectors in the editor must not return new objects or arrays on every call.
