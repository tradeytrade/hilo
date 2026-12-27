# 0008. Keystore format and location

- Status: Accepted, amended by 0017
- Date: 2026-11-30

## Context

Hilo derives all wallets from one BIP-39 seed. The seed must be encrypted at rest, unlocked per
session, and never committed by accident.

## Decision

- 24-word BIP-39 mnemonic from a CSPRNG (`@scure/bip39`), BIP-44 path `m/44'/60'/0'/0/i`
  (`@scure/bip32`).
- Vault file `keystore.json`, encrypted with `node:crypto`:
  - key derivation: scrypt (N=2^17, r=8, p=1, random salt)
  - cipher: AES-256-GCM with a random 96-bit IV
  - the header is bound as AAD
  - the password is never stored
- Location: the per-user app data directory (`%APPDATA%\Hilo` on Windows, overridable with
  `HILO_DATA_DIR`), **outside the repository**.
- Auto-lock after 15 minutes of inactivity, on kill switch, and on exit.
- One **development** vault for fork and testnets. Mainnet will require a separate vault with its
  own seed.

## Consequences

- The seed cannot be committed even if `.gitignore` were wrong.
- A wrong password or a tampered file fails the GCM tag check with a clear error.
- JavaScript cannot reliably zero memory, so this is documented as a limitation.
