# Security policy

Hilo handles wallet keys, so security reports matter, however small.

**Hilo is experimental.** It has been reviewed internally, not audited by an outside party. Sending on
mainnet is available, at your own risk and with no warranty.

## Report a problem

**Report it privately, never in a public issue:** open the repository's **Security** tab and choose
**Report a vulnerability**. Only the maintainers can read it.

Please say what an attacker could do, how to reproduce it, and which version (commit) you used. Never
include a real recovery phrase, private key, password or API key. A test wallet is enough.

This is a personal project, so there is no bounty and no guaranteed response time. You will be credited
when the fix is published, unless you prefer not to be.

## What counts

- Anything that reads, leaks or uses a key or recovery phrase without the vault password.
- A transaction that is signed without approval, or differs from what the dialog showed.
- A way around a spending limit, a schedule's budget, the kill switch or the mainnet switch.
- A website, or another user of the computer, that can reach the runner.

Malware running as your own user is outside what Hilo can protect against. The
[threat model](docs/SECURITY.md) lists every protection and its limits.

## Supported versions

Only the newest commit on `main`. There are no releases yet.
