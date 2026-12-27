# 0019. Who may sign: confirmations, step-up, and schedule grants

- Status: Accepted
- Date: 2026-12-05
- Amends: 0007, 0013

## Context

From M5 the runner signs transactions. Two questions must be answered before the first one:

1. **A session alone can both ask and approve.** A confirmation is an API call authorized by the
   same session (ADR-0018) that started the run. Whoever steals a session can therefore start a
   send and confirm it. On a fork or testnet that costs nothing real, but the design must already
   hold when mainnet is enabled.
2. **Schedules (M6) sign while nobody is there**, but the vault locks after 15 minutes without use.
   The options were: schedules run only while unlocked; an explicit "stay unlocked for schedules"
   mode; or per-script signing permissions enforced by the runner.

## Decision

### Every write goes through one pipeline

validate → simulate → spending limits → **authorize** → sign (journal `tx.signed`) → broadcast →
receipt check. The runner, not the request, decides which kind of authorization a transaction
needs. A step that has not passed cannot be skipped: the signer only accepts an authorization
object that the pipeline builds after the earlier steps, for the exact transaction they checked.

### Authorization levels

| Level                 | How                                                                | Enough for                                                                                                                                                                                |
| --------------------- | ------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Confirm**           | A click in a connected tab (session)                               | Fork and testnet transactions **within the spending limits**                                                                                                                              |
| **Step-up**           | Confirm **plus the vault password**, checked by the runner         | Any **mainnet** transaction (plus the typed phrase, ADR-0007); anything **above a limit**; an **unlimited approval**; **changing limits**; **creating a grant**; showing the backup words |
| **Grant** (M6, below) | A permission created earlier with a step-up, checked by the runner | Unattended transactions of one script that stay inside the grant                                                                                                                          |

- A confirmation binds the **exact transaction**: the runner keeps the pending request and the
  digest of what it simulated (chain, from, to, value, data, gas and fee caps). The approving call
  must send that digest back; anything else is refused. Approving cannot change what is sent.
- The password check is `Keystore.verifyPassword`, with the same throttle as unlock. It works
  while the vault is unlocked, so a stolen session never learns or bypasses it.
- The limits themselves can only be raised with a step-up, so a session cannot first raise a limit
  and then confirm "within limits".
- A stolen session on a fork or testnet can still confirm small sends. That is accepted: there is
  no real money there, and the confirmation is visible in every open tab.

### Schedules: per-script signing grants (recommended and chosen)

A **grant** is created with a step-up and is enforced by the runner on every transaction:

- **Scope:** one script, pinned by the hash of its graph (any edit voids the grant); one wallet;
  one network.
- **Amounts:** a cap per transaction and a total budget per token for the grant's lifetime, as
  bigint amounts (ADR-0006). The global spending limits still apply; the smaller one wins.
- **Destinations:** allowed transfer recipients, and allowed contracts with allowed functions
  (for example the Uniswap V3 router's `exactInputSingle`, or ERC-20 `approve` to that router for
  an exact amount). Anything else is refused, and the run fails with a readable reason.
- **Expiry:** 24 hours by default, 7 days at most. Revocable at any time.
- **Memory only.** When a grant is created the runner derives that one wallet's key and keeps it
  in memory until the grant ends. The vault itself still auto-locks: other wallets, the words and
  any confirmation outside the grant need the password as usual. A **manual Lock**, the kill
  switch and a runner restart end every grant; schedules then pause and report missed runs.
- **No shortcut through the pipeline:** a granted transaction is still validated, simulated and
  limited. The grant only replaces the confirm step.
- **Mainnet grants** are not offered until mainnet support is designed (M7 at the earliest).

Rejected:

- _Schedules only while unlocked_ is simple, but pushes users to raise the auto-lock to its
  maximum, which keeps every wallet and the words one session away for hours.
- _A "stay unlocked" mode_ lets whoever holds a session sign anything, from any wallet, to anyone,
  while the user is away.

### What M5 builds so this fits

- `authorize()` returns an `Authorization` that is either `confirmed` (with `stepUp: boolean`) or,
  from M6, `granted`. The signer takes its key from the unlocked vault, or from the grant.
- M5 implements Confirm and Step-up for transactions and limits; grants arrive with schedules in
  M6, on the same pipeline.

### As built in M6

- `Grants` (`apps/runner/src/schedules/grants.ts`) holds each grant: the script's `behaviorHash`
  (settings, variables, blocks with config and literals, wires; positions and comments excluded),
  one wallet, one network, budgets per token (per transaction and in total), recipients (listed
  addresses, optionally the user's own wallets), whether swaps are allowed, and an expiry (24 h by
  default, 7 days at most). The keystore keeps the grant's key in memory (`holdForGrant`) and signs
  a `granted` authorization only with it, for that wallet.
- Allowed calls: a native transfer or an ERC-20 `transfer` to an allowed recipient; with swaps, the
  verified Uniswap router, and `approve` of that router for at most the per-transaction budget.
  Everything else is refused, and so is anything above the global limits: a scheduled run never
  steps up, and a confirmation it would need counts as declined.
- Ending a grant: expiry, pause or deletion of the schedule, a changed script (hash), a manual lock,
  the kill switch, or a restart. Auto-lock does not end grants.
- The scheduler runs the latest due time once after a pause and reports the others as missed; an On
  Balance Change schedule polls its wallet and fires on a change, but not on the change its own run
  made.

## Consequences

- The password is typed more often on mainnet and for large amounts, which is the point.
- A schedule runs only as long as its grant: after a reboot it waits until the user grants again.
- If a stronger factor arrives later (WebAuthn, an OS prompt), it replaces the password in the
  step-up without changing the pipeline.
