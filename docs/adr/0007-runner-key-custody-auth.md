# 0007. Runner-only key custody and local auth

- Status: Accepted, amended by 0017
- Date: 2026-11-30

## Context

The runner holds wallet keys and listens on localhost. Any website open in the browser can send
requests to localhost, and DNS rebinding can make a remote origin resolve to 127.0.0.1. Other
local processes can also reach the port.

## Decision

- The runner binds to `127.0.0.1` (or `::1`) only. It refuses any other address at config load and
  again right before `listen()`.
- A random 32-byte token is generated on every runner start, written to `<dataDir>/runner.token`,
  and passed to the editor Jupyter-style (`#token=` URL fragment → `sessionStorage`).
- Every request requires all of:
  - `Host` ∈ {`127.0.0.1:<port>`, `localhost:<port>`}, which blocks DNS rebinding
  - an allow-listed `Origin`
  - a constant-time bearer-token match
- WebSockets authenticate with a single-use, 30-second ticket obtained via an authenticated POST.
- The browser never receives key material. The keystore API only lists, derives and signs.

## Consequences

- A malicious page cannot read or trigger anything without the token.
- Malware running as the same user can read the token file. That is outside the threat model
  (docs/SECURITY.md).
