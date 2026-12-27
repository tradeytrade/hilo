# Milestone 6 — independent security review

A fresh agent that had not seen the implementation reasoning reviewed `m6/safety-scheduling`
against `main` (2026-12-06). It was told to read only, never contact a network, and report only what
it could trace in the code. Focus areas, in order:

- signing outside a grant's scope;
- grant key handling;
- the kill switch;
- the scheduler;
- the token safety sandbox;
- Telegram;
- authentication of the new routes.

Its report is below, as delivered (its lists are formatted for reading). Line numbers refer to the
code before the fixes. What was done about each finding is in [the response](#response) at the end.

---

# Hilo M6 (`m6/safety-scheduling`) security review

I reviewed this read-only, using `git diff main...HEAD` and the files it touches. I ran nothing and
changed nothing. Every finding below can be traced in the code. I found no high-severity issue:
nothing lets a session-only caller or a scheduled run get a transaction signed outside a grant's
wallet, network, recipients, router or budgets.

## Findings

### R1 (medium): A grant approves whatever script is saved when the password arrives, not the version the user looked at

- **What is wrong:**
  - `POST /api/v1/schedules` and `/:id/resume` accept only `scriptId`, `triggerId`, `grant` and
    `password` (`apps/runner/src/http/routes/schedules.ts:7-13`).
  - `Scheduler.#grant` hashes whatever `scripts.get(scriptId)` returns at that moment
    (`apps/runner/src/schedules/scheduler.ts:213`, `249`, `524`).
  - `resume` says so explicitly ("which may have changed: the password approves this version",
    `scheduler.ts:240-243`).
  - The editor sends no hash of what it shows (`apps/editor/src/runner/schedules-store.ts:85-104`).
  - Saving or replacing a script (`PUT /api/v1/scripts/:id`) needs only a session.
- **Scenario:** Another session (a copied tab, or anything that holds a session) overwrites the
  saved script just before the user types the password, or while a schedule is paused for "script
  changed". Resume is a single password field in the Schedules tab (`schedules-tab.tsx:491-502`) and
  does not show the new version. The password then approves the attacker's graph. That graph stays
  inside the grant's scope, but it can, for example, spend the whole swap budget on a token of its
  choosing, or send to any allowed recipient at the times it picks.
- **Fix:** Have the editor send `behaviorHash` (or the graph) of what it displays. The runner should
  refuse the request with 409 if the saved script's hash differs. On resume after "script changed",
  show the changes before asking for the password.

### R2 (medium): Two pause paths leave the grant's key in memory, and nothing lists the grant

- **What is wrong:** `#fire` → `#blocked` → `#pause` (`scheduler.ts:321-326`, `471-478`) deletes
  `schedule.grantId` without calling `grants.end()` when the script was deleted
  (`scheduler.ts:399-402`) or the kill switch is on (`scheduler.ts:392-394`). Only the "script
  changed" branch ends the grant (`scheduler.ts:403-407`). The key stays in `Keystore.#grantKeys`
  until expiry (up to 7 days), a manual lock, or a kill-switch press. Expiry is only noticed lazily,
  through `Grants.get` or `list`. `Scheduler.list()` shows a grant only through `schedule.grantId`
  (`scheduler.ts:189-192`), so the orphaned grant is invisible and cannot be revoked from the UI.
- **Scenario:** The user deletes a scheduled script with `DELETE /api/v1/scripts/:id` (session
  only). On the next tick the schedule pauses, but the wallet key stays decrypted in memory for days.
  It is not usable for signing, because no run can be bound to that grant any more. It still breaks
  the SECURITY.md promise that the key is gone once the grant ends. The kill-switch branch is
  reachable through R3.
- **Fix:** In `#pause`, call `this.o.grants.end(schedule.grantId, reason)` whenever a `grantId` is
  set, or have `#blocked` end the grant on every branch. Also sweep expired grants on each tick.

### R3 (low): Creating or resuming a schedule can produce a live grant after the kill switch was pressed

- **What is wrong:** `create()` never checks `killSwitch.tripped` (`scheduler.ts:207-238`), and
  `Grants.create` does not check it either. `resume()` checks it only before its awaits
  (`scheduler.ts:246`). The grant is registered only after `tokenInfo`, `uniswap` and the scrypt
  work in `holdForGrant` complete (`scheduler.ts:503`, `517`, `521`). `killSwitch.onTrip` →
  `grants.endAll` (`create-context.ts:82-84`) fires once, on the trip, so it misses a grant added
  afterwards.
- **Scenario:** The kill switch is on, or gets pressed while the password is being checked. The
  schedule becomes `active` with a held key. The next tick pauses it through the kill-switch branch
  of R2 and leaves the key orphaned. Signing stays blocked, because `#beforeSigning` checks the
  switch (`pipeline.ts:777`).
- **Fix:** Refuse in `create()` when the switch is on, check it again after `grants.create` returns
  (and end the new grant if it is on), or have `Grants.create` refuse while it is tripped.

### R4 (low): Concurrent create or resume requests race

- **What is wrong:** The duplicate check runs at `scheduler.ts:214`, before the awaits, and `push`
  happens at `scheduler.ts:235`. In `resume`, the old grant is ended at `scheduler.ts:254-256`
  before `await this.#grant`.
- **Scenario:**
  - Two create requests for the same trigger produce two active schedules, so every cron time runs
    twice, against two separate budgets.
  - Two resume requests on the same schedule each create a grant. The second overwrites
    `schedule.grantId`, and the first becomes an orphan holding a key, as in R2.
  - Both need the password, so this is about integrity, not a bypass.
- **Fix:** Use a per-schedule (or per-script+trigger) in-flight lock, and check for duplicates again
  after the await.

### R5 (low): Network fees are outside grant budgets, and anyone can trigger an On Balance Change schedule

- **What is wrong:** Grant budgets and the global limits check only `counted(intent)`, which is
  value and approvals, not gas (`grants.ts:186-198`, `pipeline.ts:175-180`). An On Balance Change
  schedule fires on any change of the watched balance (`scheduler.ts:379-383`), as often as every
  5–10 s (`on-balance-change.ts:17`, `TICK_MS`).
- **Scenario:** A third party sends dust to the watched address on every poll. Each change starts a
  scheduled run that pays gas. Over a 7-day grant that is thousands of fee-paying transactions,
  limited only by the native balance, not by the budget.
- **Fix:** Count `gas × maxFeePerGas` against a native fee budget (or the native budget), and/or cap
  runs per hour per schedule, or ignore changes below a threshold.

### R6 (low, defense in depth): The grant check trusts the capability's `spends` and does not decode swap calldata

- **What is wrong:**
  - For an ERC-20 `transfer`, the decoded amount (`call.args[1]`) is never compared with `spends`
    (`grants.ts:225-231`). The budget check uses `spends` only (`grants.ts:187-198`).
  - For `swap`, only `intent.to === router` is checked (`grants.ts:247-250`). The calldata's
    `recipient`, `tokenIn` and `amountIn` are not checked.
  - Today `onchain.ts` builds these consistently (`recipient: owner.address`, `onchain.ts:309`;
    spends equal the encoded amount, `onchain.ts:134-144`, `317-323`).
  - The pipeline's validate stage covers only native value (`pipeline.ts:236-246`).
- **Scenario:** A future capability bug, such as a mis-declared spend or a swap recipient taken from
  config, would sign outside the grant without the grant noticing.
- **Fix:** In `#targetRefusal`, check the decoded transfer amount against the matching spend. For
  swaps, decode SwapRouter02 `exactInputSingle`/`multicall` and require recipient = grant address
  (or the router plus unwrap to the grant address), with `amountIn`/`tokenIn` equal to the declared
  spend.

### R7 (low, defense in depth): `authorizeGranted` mints for any grant id without checking scope, and no test confines it to the pipeline

- **What is wrong:** `ConfirmationBroker.authorizeGranted(digest, grantId)` is a public method with
  no checks (`tx/confirmations.ts:68-70`). The scope check exists only in the pipeline
  (`pipeline.ts:288-302`). `write-paths.test.ts` restricts `issueAuthorization` and
  `signTransaction`, but not `authorizeGranted`. `RunnerHost` holds the broker
  (`runner-host.ts:46`). The test "the pipeline signs only after the confirmation stage" looks only
  for `broker.authorize(` (`write-paths.test.ts:121-129`).
- **Scenario:** Code added later could get a `granted` authorization for any digest. Keys are still
  safe only because `signTransaction` is confined to the pipeline.
- **Fix:** Move the `refusal`/`use` check into `authorizeGranted`, passing it the `Grants` and
  intent, or add `authorizeGranted` to the write-paths allow-list as pipeline-only.

### R8 (low): A balance trigger re-learns its baseline from a single read after its own run

- **What is wrong:** `#finished` clears `watch.balance` and resets `polledAt`
  (`scheduler.ts:447-452`). The next poll stores whatever one `balanceOf` call returns as the new
  baseline (`scheduler.ts:379-381`).
- **Scenario:** The pipeline itself notes that public RPCs balance requests across nodes that lag
  each other (`pipeline.ts:404-406`). If a lagging node returns the balance from before the run, the
  following poll sees the run's own change and fires again. The script then triggers itself, which
  `#finished` is meant to prevent.
- **Fix:** Take the baseline at a block number at or after the run's last receipt (`balanceOf` at
  that `blockNumber`), or require two identical reads before accepting a baseline.

### R9 (low): Notifications are unthrottled, and their once-only records are never cleaned up

- **What is wrong:** Every failed scheduled run sends a Telegram message (`scheduler.ts:453-457`),
  so a script that fails every minute sends one a minute. `run-notified:<run>:<step>` and
  `run-wallet:` rows go into `settings` and are never deleted (`runner-host.ts:146-153`, `73-80`), so
  they grow with every scheduled run.
- **Fix:** After N consecutive failures, send one message and pause (or rate-limit). Store the
  once-only markers per run and prune them with run history.

## What I checked and found sound

- **Scope enforcement in the pipeline:**
  - The wallet and network must match.
  - Native and ERC-20 transfers are limited to allowed recipients, decoded with viem.
  - Approvals must be ERC-20 `approve`, to the router only, at most per-transaction (so never
    unlimited).
  - Revokes and other purposes are refused.
  - Per-transaction and total budgets are checked per token.
  - A run that would need a step-up of the global limits is refused rather than asked
    (`pipeline.ts:289-301`).
  - Budgets are checked again and charged under the per-wallet nonce lock, after `#limitsStill`, so
    concurrent runs cannot overspend (`pipeline.ts:329-340`, `grants.ts:203-213`).
  - The charge happens before signing and is not refunded, which is the conservative choice.
- **Authorization:** A `granted` authorization must name its grant (`authorization.ts:72-74`). It
  is single-use and bound to the digest. The keystore signs it only with that grant's held key, and
  only if index and address match (`keystore.ts:354-392`). A missing or ended grant fails closed.
- **Run binding:**
  - Only the scheduler binds runs (`run-manager.ts:95-97`).
  - Resuming an active run is refused, and resuming a finished scheduled run is not bound, so it
    needs the human confirmation (`run-manager.ts:84-87`).
  - A bound run whose grant ended is refused, and never falls back to the broker
    (`grants.ts:166-177`).
  - Require Confirmation in a scheduled run counts as declined (`runner-host.ts:119-127`).
- **`behaviorHash`:** It covers settings, variables, node id/type/config/literals and wire
  endpoints. Only name, positions, `ui`, comments and edge ids are excluded. None of those affect
  execution: the engine's own fingerprint is the same, and exec fan-out is forbidden by validation.
  Any change is detected at fire time and ends the grant.
- **Held key handling:** The key is a byte copy, wiped on release. It is never returned, logged or
  persisted: `GrantView` has no key, and `signWithKey` works on bytes. A manual lock wipes all keys
  and ends the records (`keystore.ts:312-327`, `create-context.ts:56-61`). The kill switch ends all
  grants through `onTrip`. Shutdown trips the switch and locks. A restart pauses every schedule
  (`scheduler.ts:131-139`). Pause and delete end the grant. Auto-lock deliberately leaves grants
  alone.
- **Kill switch:**
  - Pressing needs a session.
  - Reset needs the password, which goes through the keystore's throttled `#decrypt`.
  - The state persists across restarts, and a damaged record reads as "on".
  - It blocks new runs (`run-manager.ts:69-74`) and every signature (`pipeline.ts:777`, including
    Speed up and Cancel).
  - It aborts active runs and pauses schedules.
  - Reset does not resume any schedule.
- **Routes:** All M6 routes are authenticated by default. Only health, hello and claim are public,
  and health does not include the kill switch. Create, resume, kill-switch reset and
  `DELETE /limits` need the password. Pause and delete need only a session, by design. The leak
  test covers every new route.
- **Token sandbox:**
  - It trades only against its own anvil on 127.0.0.1, through an impersonated random address (no
    key).
  - Any error, timeout or abort is a failure, never a pass. Failing to buy or sell scores 100 /
    `sellable: false`.
  - The node also enforces `maxTaxPct`, so a sale that returns nothing fails on its tax.
  - Gas is capped at 5M, there is a 30 s receipt timeout and a 120 s overall race, and the fork is
    always closed in `finally`.
  - Error text keeps only the first line, with the RPC URL replaced (`token-safety.ts:16-19`).
- **Telegram:**
  - The token is format-checked and never appears in errors: fetch errors are replaced, and API
    descriptions have the token masked.
  - Messages are sent as plain text without a parse mode, with link previews off and a 15 s
    timeout.
  - The Notify block sends at most once per step, marked before sending.
- **Scheduler:**
  - It does not run while paused, without a live grant, or with the kill switch on.
  - It never starts a second run while the previous one is still active.
  - After a sleep, it runs only the last due time.
  - Schedules are limited to fork and testnet networks, and the run mode is checked against the
    script's network.

---

## Response

Every finding is fixed. Each fix has a test.

| ID  | Status        | What was done                                                                                                                                                                                                                                                                                                                                                                              |
| --- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| R1  | Fixed         | Create and resume take the script as the editor shows it; the runner compares its behavior hash with the saved script's and refuses with 409 if they differ. "Grant again" needs the schedule's script open in the editor (it saves it first, then sends it), so the password approves what is on screen. Showing a diff of what changed is not built: the canvas is the diff.             |
| R2  | Fixed         | `#pause` ends the grant whenever there is one, so every pause wipes the key. Each tick sweeps expired grants.                                                                                                                                                                                                                                                                              |
| R3  | Fixed         | Create and resume refuse while the kill switch is on, and check it again after the password: a grant made while it was pressed is ended at once (409).                                                                                                                                                                                                                                     |
| R4  | Fixed         | One grant at a time per trigger (create) and per schedule (resume); a concurrent request gets 409, and create checks for a duplicate again after the password.                                                                                                                                                                                                                             |
| R5  | Fixed         | The most a transaction can pay for gas counts toward the native budget's total (not its per-transaction amount). An On Balance Change schedule runs at most 6 times an hour; further changes count as missed.                                                                                                                                                                              |
| R6  | Fixed         | An ERC-20 transfer's encoded amount must equal its counted spend. A swap must be the router's `multicall` of one `exactInputSingle` and at most one `unwrapWETH9`, paying out to the grant's wallet (directly or through the unwrap), with `amountIn` equal to the value sent or the declared token spend.                                                                                 |
| R7  | Fixed         | `write-paths.test.ts` allows `authorizeGranted` only in the broker and the pipeline, and checks that the pipeline calls it once, after the grant's refusal check.                                                                                                                                                                                                                          |
| R8  | Fixed         | A baseline needs two equal reads in a row (also after the schedule's own run).                                                                                                                                                                                                                                                                                                             |
| R9  | Fixed in part | One message when a schedule's runs start failing; after 3 failures in a row it pauses (with one more message). The `run-notified:` and `run-wallet:` markers are kept: a finished run can still be resumed by hand, and the markers are what stop a second message or a second wallet on resume. They are a few bytes per scheduled step; pruning them with run history is left for later. |
