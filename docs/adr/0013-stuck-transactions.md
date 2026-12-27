# 0013. Stuck transactions: classification, Speed up and Cancel

- Status: Accepted
- Date: 2026-11-30

## Context

ADR-0009 re-broadcasts the same signed bytes after a crash, which is only correct while those bytes
can still succeed. A tx can get stuck because its fee is below the current base fee
(**underpriced**), or it can become unable to succeed at all, e.g. a swap whose `deadline` has
passed (**doomed**). Re-broadcasting either one forever would block the wallet's nonce, and with it
every later transaction from that wallet.

## Decision

- Every journaled tx without a receipt is classified, on startup and periodically:
  - `pending`: still waiting, fee competitive
  - `dropped`: re-broadcast the same bytes
  - `underpriced`
  - `doomed`: an `eth_call` of the same tx at `latest` reverts
  - `replaced`: the nonce was used by another hash
  - `confirmed`
- **Speed up** (replace-by-fee): the same tx with the same nonce, re-signed with `maxFeePerGas` and
  `maxPriorityFeePerGas` each raised by at least 12.5 % (and at least to the current market). It
  goes through simulation, limits and confirmation again, because the fee is new spend. It is not
  offered for `doomed` txs.
- **Cancel**: a 0-value self-transfer from the same wallet, with the same nonce, bumped fees and
  21,000 gas. Once it lands, the original can never execute. The step is marked `cancelled` and
  the run stops there.
- Both are **explicit user actions**, shown as "Speed up" / "Cancel" in Run History and on the
  step's node, together with the fee difference. Nothing replaces a tx automatically.
- Replacements are journaled as `tx.replacement.signed`, linked to the original. Whichever hash
  confirms first is the step's result, and the journal records which one.

## Consequences

- A stuck nonce never silently blocks a wallet: the UI always offers a way out.
- Exactly one of {original, replacement} can land, which preserves ADR-0009's no-double-send
  guarantee.
- M5 adds tests on Anvil with manual mining:
  - an underpriced tx is sped up and the replacement lands
  - a swap with an expired deadline is classified `doomed` and cancelled
  - the original hash is never mined afterwards
