# 0025. Removing empty wallets

- Status: Accepted (2026-12-21). The owner wrote the design; this records it and how it was built.
- Date: 2026-12-21

## Context

Wallets come from the seed phrase, so they cannot be destroyed: anyone with the words can derive
them again. A list that only grows gets hard to use, though, especially after scripts that create a
wallet on every run. The owner asked for a way to remove wallets that hold nothing, and to bring them
back.

## Decision

### 1. Remove means archive

Removing a wallet sets `archived_at` on its row. Nothing else changes: the address, the index and the
label stay. An archived wallet is left out of the wallet list, the balances, the scripts' wallet
pickers and runs, and it can be restored at any time with the same index and address. Its index is
never given to a new wallet: the next index is still the highest one ever used, plus one. The
keystore keeps checking archived wallets against every vault it opens.

No password is asked for: archiving is reversible, and it signs nothing.

### 2. A wallet must be empty

The check reads every network of the wallet's family except local forks (a fork resets, and its money
is play money):

| Family | Testnets                                                                       | Mainnets (read only)                                       |
| ------ | ------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| EVM    | Base Sepolia, Arbitrum Sepolia, OP Sepolia, Polygon Amoy, BNB testnet, Sepolia | Base, Arbitrum One, Optimism, Polygon, BNB Chain, Ethereum |
| Solana | Devnet                                                                         | Solana                                                     |

- **EVM:** the native coin, plus every token Hilo knows on that network: its stablecoin, its wrapped
  coin, and every token the wallet ever traded or held in Hilo's history (a fork's tokens are
  checked on its mainnet). EVM has no way to list all the tokens an address holds, so a token
  Hilo never saw cannot be detected. The confirmation says so.
- **Solana:** the native coin and every token account the wallet owns, in both token programs,
  listed on-chain. An empty token account still holds its rent, so it counts as not empty.
- A network that does not answer counts as not checked, and removal waits until it can be.

Each network gives one result: empty, holds something (what), or could not be checked (why).

### 3. Closing empty token accounts (Solana)

On Devnet, Hilo offers to close the wallet's empty token accounts first, sending their rent to
another wallet the person picks. It is a normal transaction through `SolanaPipeline`, with the usual
confirmation. Accounts with a balance are never closed. On mainnet Hilo cannot sign, so empty
accounts there block removal and the message says to close them with another wallet app.

### 4. What else blocks removal

- a transaction of the wallet that is not settled (signed, broadcast or stopping);
- a schedule, active or paused, whose grant or script uses the wallet;
- being the last wallet of its family.

Each blocker is named, with what to do about it.

### 5. Reading mainnet (an exception to SECURITY.md §3.4)

Until now no code path could reach a mainnet RPC. Development wallets have the same addresses on
mainnet, so real money sent there by mistake would otherwise go unnoticed. The owner chose
(2026-12-21) to read mainnet, read-only:

- `MainnetReader` (`packages/chain/src/mainnet-reader.ts`) can read balances, token balances and
  token accounts, and nothing else. It has no method that sends, simulates or signs, and the
  pipelines still refuse every mainnet network at their first stage.
- It reads from the RPCs forks already read from (`BASE_RPC_URL`, …, `SOLANA_MAINNET_RPC_URL`), or the
  public default, plus `ETHEREUM_RPC_URL` for Ethereum. Each must prove its chain (the EVM chain ID,
  or Solana mainnet's genesis hash) before it is used.
- Checking a wallet sends its address to those RPCs. Hilo does this only when someone asks to remove a
  wallet, or a script runs Remove Wallet.

SECURITY.md §3.4 changes from "no path to mainnet" to "no path that signs for or sends to mainnet".

### 6. Checks run when asked

Checking one wallet is a few dozen requests to public RPCs. Checking every wallet whenever the panel
opens would run into their rate limits, so the panel checks a wallet when its **Remove** button is
pressed. The result is kept for a minute. Until then the button is enabled, unless a blocker known
without the network (a pending transaction, a schedule, the last wallet) already applies. Removing
checks again on the runner, whatever the editor showed.

### 7. Scripts

- **Remove Wallet** (`wallet.remove`): runs the same checks and archives the wallet when they pass.
  Outputs `Removed` (yes or no) and `Reason`, and logs the reason. In simulation it removes the
  wallet from that simulation only, with the same rules: a simulated wallet that holds anything, or
  the last of its family, stays.
- **Clean up empty wallets** (template): For Each Wallet, Remove Wallet (which logs each reason),
  then one notification when every wallet was checked.
- A script that names an archived wallet gets an error on that block, with a **Restore** button.
  A run that reaches such a wallet fails with the same words.

## Consequences

- One migration adds `wallets.archived_at`. Old data loads as it is.
- A wallet's addresses reach mainnet RPCs when it is checked; this is documented in SECURITY.md.
- Tokens Hilo never saw on EVM are not detected, which the UI states.
