# Changelog

What has changed for people who use Hilo, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). There are no releases yet: everything below is on
`main`.

## Unreleased

### Added

- **Auto-signing rules** (Settings → Auto-signing): what a script may do without asking, by network, wallet,
  action, token, amount, recipient and script, until a date you choose. Everything else asks as before.
  A script you choose is pinned to its current version, which you can turn off, and the tokens it buys are
  listed for you. A rule buys only the tokens in its list, unless you tick "Any token".
- **Auto-approve everything**, off until you turn it on. On mainnet it suggests $100 a day, which you can change
  or remove.
- **Schedules on mainnet**, and up to 30 days everywhere. The form says how many runs that covers.
- **Resume:** after a restart, one password brings back your rules and schedules, with the same expiry and what
  was left of their budgets.
- A message before a rule or schedule expires, in the console and on Telegram.
- History and the console name the rule that signed a transaction.
- **Sending on mainnet.** A network works once its RPC is in `.env` ([setup](docs/SETUP.md#mainnet)).
- Hilo opens in the mode you used last. The first time, that is Simulation.
- **Lock** in the top bar while the mainnet vault is open.
- **Mainnet limits: Careful, Normal or No limits**, chosen with the mainnet vault and changed in Settings.
- A **Settings** window (the gear at the top right).
- A public repository. Work before this date happened in a private one.
- A logo, a README with pictures, a [setup guide](docs/SETUP.md), a [tutorial](docs/TUTORIAL.md), and the files
  an open project needs: license, contributing guide, code of conduct and security policy.

### Changed

- Mainnet is always available: there is no switch, and `HILO_ENABLE_MAINNET` is no longer used. Remove it from
  your `.env`.
- Fewer warnings: the red band, the notice about real money and texts that only repeated the obvious are gone.
  Networks and mainnet's red color stay, and so do real errors.
- Mainnet asks once per transaction, like a testnet. There is nothing to type but the vault password, above
  your limits.

### Fixed

- A transaction shows as confirmed up to four seconds sooner, and no longer waits when the computer's clock is
  set back.
- A run no longer ends because the RPC failed for a moment while it waited for a transaction.
- An unclear answer from the RPC while sending no longer counts as "refused": Hilo looks for the transaction instead
  of offering to send it again.
- A swap never uses a worse pool because the price of a better one could not be read.
- A swap that landed is no longer shown as failed when its result could not be read.
- Cancel works on Arbitrum, where a transaction needs more gas.
- Swaps on the Solana fork no longer fail at random: they avoid small pools that move too fast for a copy.

## 2026-12-27

### Added

- **Mainnet, still locked for sending:** a separate vault with its own password, mainnet versions of every
  network, a red band and dialog that cannot be missed, and lower default limits
  ([ADR-0028](docs/adr/0028-mainnet-and-auto-signing.md)).

### Fixed

- A new Wallet block starts with a wallet you have, instead of "Unknown wallet".
- Jupiter swaps that pass through another token count the deposit for its account.

## 2026-12-22

### Added

- **Reset the development vault** from the Wallets tab.

### Changed

- `pnpm start` runs a bundled runner, so it is ready in under a second.
- Many small fixes and clearer messages across the editor.

## 2026-12-21

### Added

- **Arbitrum, Optimism, Polygon and BNB Chain**, on local forks and testnets.
- Empty wallets can be removed, and brought back.

### Changed

- Solana is much faster: requests are queued and grouped, and most prices are read on chain.

## 2026-12-20

### Added

- **Tokens on Solana:** create, launch on pump.fun or Meteora, graduate, sell in batches, and bundles.

## 2026-12-19

### Added

- **Solana:** wallets from the same recovery phrase, transfers, and swaps through Jupiter.
- `pnpm start`, which starts everything and opens the editor signed in.

## 2026-12-07

### Added

- **Token Safety Check**, schedules with a budget and an expiry, balance triggers, Telegram messages, and the
  kill switch.

## 2026-12-06

### Added

- **On-chain actions:** transfers, swaps and approvals, each simulated and confirmed first, with spending
  limits.

## 2026-12-05

### Added

- **The runner and the encrypted vault**, with a backup check of the recovery words.

## 2026-12-02

### Added

- The visual editor, the script engine and simulations.
