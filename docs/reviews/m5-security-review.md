# Milestone 5 — independent security review

A fresh agent that had not seen the implementation reasoning reviewed `m5/onchain-actions` against
`main` (2026-12-05). It was told to read only, never contact a network, and report only what it
could trace in the code. Focus areas:

- bypasses of confirmation, limits and simulation;
- double-send risks;
- approval handling;
- the bootstrap/session flow and restore-from-words.

(A first review run was stopped before it reported, when the previous session ended. This is a
second run from scratch with the same scope.)

Its report is below, unedited. Line numbers refer to the code as it was then, before the fixes.
What was done about each finding is in [the response](#response) at the end.

---

# Hilo M5 (`m5/onchain-actions`) security review

## Summary

The pipeline's skeleton holds up. Every signature I traced needs an `Authorization` issued by `ConfirmationBroker` after simulate, gas and limits. The keystore checks it against a digest of chain, from, to, value, data, gas and fees before it touches the key. Bytes are journaled before broadcast, and resume re-sends the same bytes rather than signing again. Sessions and startup codes are built carefully.

The weak spots are where the checks sit around the pipeline, not inside it:

- **(a) The dialog trusts token metadata from the script.** Symbol, decimals and address come from the graph and are never checked against the chain. A script can therefore show "1 USDC" while signing a far larger amount, and the step-up prompt repeats the same false amount.
- **(b) Speed up / Cancel accepts a transaction the node refused.** That revives it with no limit check, no step-up and no ledger entry. It can also displace an unrelated pending transaction.
- **(c) The daily limit can be exceeded.** Limits are checked before the dialog and recorded only at signing, so concurrent sends all pass. Approvals are never recorded in the ledger at all.
- **(d) Smaller nonce and receipt edge cases**, below.

Nothing reaches mainnet. Contract addresses carry a source and are checked with `getCode`. I found no key, word or password leaking into logs, responses or errors.

**Scope (files read):** CLAUDE.md, docs/SECURITY.md §3.5–4, docs/adr/0018, 0019, `git diff main...HEAD --stat`, and these files:

- apps/runner/src/tx/{pipeline, authorization, confirmations, limits, nonce-manager, tx-chain, tx-store, write-paths.test}.ts, plus the test names in pipeline.test.ts
- apps/runner/src/keystore/{keystore (diff, sign path, throttle, #exclusive, #open), sign-transaction, mnemonic (diff), vault (diff)}.ts
- apps/runner/src/runs/{onchain, runner-host, run-manager (diff)}.ts, apps/runner/src/create-context.ts, apps/runner/src/main.ts (diff)
- apps/runner/src/http/{server, auth, sessions, errors, logging}.ts, apps/runner/src/http/routes/{transactions, keystore}.ts
- packages/chain/src/{chain-clients.ts, uniswap/swap.ts, uniswap/deployments.ts}
- packages/engine/src/{run-graph.ts (#step, #runStep, #inputs), step-values.ts, kill-switch.ts}, packages/graph/src/values.ts, packages/nodes/src/{data/token.ts, actions/approve-token.ts, shared/values.ts}
- apps/editor/src/runner/confirm-store.ts, apps/editor/src/shell/transactions.tsx, apps/editor/src/shell/wallets/restore-vault.tsx

I ran no tests and changed nothing.

---

## Findings

### R1. The dialog's token, amount and decimals come from the script, unchecked against the chain — High (design-level; fork/testnet only today) — CONFIRMED

**Location:**

- apps/runner/src/runs/onchain.ts:76-112 (transfer), 121-140 and 169-199 (approve), 206-281 (swap)
- packages/engine/src/run-graph.ts:400 and 416-417 (literals decoded straight into the pin)
- packages/graph/src/values.ts:22-27 and 37-49 (a `TokenRef` is any `{chainId, address, symbol, decimals}`)

**Description:** `Amount.token` reaches the capabilities as-is. A literal on an action's `amount` pin is decoded by `decodeForPin` with only a schema check. The `Token` node reads metadata from the chain, but nothing forces scripts to use it. `transfer`/`approve`/`swap` then use `token.symbol` and `token.decimals` for:

- the dialog `lines` and `title`,
- `describe()`, which writes the step-up reason.

Nothing compares them with `chains.tokenInfo(token.address)`. In addition:

- The transfer lines never show the token contract address.
- The swap lines show neither token address.
- `request.amount.token.chainId` is never compared with `request.chain`.

Limits do compare raw amounts against chain-read decimals. But a token without a limit, or an amount above the limit, only produces a step-up whose message uses the same false description. The password then confirms the lie.

**Failure scenario:** The user imports a shared script. Its Transfer node has the literal amount `{raw:"1000000000000000000", decimals:18, token:{address:<USDC, 6 decimals>, symbol:"USDC", decimals:18}}`.

1. The dialog says "Send 1 USDC" to 0x….
2. No USDC limit is set, so it asks for the password with "1 USDC: this token has no spending limit set."
3. The user types the password.
4. The transaction signed is 10^12 USDC (simulation passes if the balance covers it).

The same pattern works for:

- an approval: "Allow the spender to spend 1 USDC, exactly" while approving 10^30 raw, which is below the 2^255 "unlimited" threshold;
- a token whose symbol is spoofed (address of WETH, symbol "USDC").

**Fix:** In `OnchainActions`, re-read `tokenInfo` for every token the request names. Refuse when the script's symbol or decimals differ from the chain, or when the token's `chainId` differs from the request's chain. Build every line and every `describe` from the chain-read metadata only. Show the token contract address in the transfer and swap lines (and the router for swaps). Better still, show a decoded call (`to`, function, arguments) so the dialog covers every signed field, as SECURITY.md §3.5 claims ("the editor shows every field").

### R2. Speed up / Cancel accepts a refused transaction: it is revived with no limit check or step-up, its spend is never recorded, and it can displace another pending transaction — Medium — CONFIRMED (the displacement part is PLAUSIBLE)

**Location:**

- apps/runner/src/http/routes/transactions.ts:102-118 (no state check)
- apps/runner/src/tx/pipeline.ts:372-415 (`status`), 421-478 (`replace`), 663-671 (refused)
- apps/runner/src/tx/tx-store.ts:171-181 (refusal deletes the spends) and 252-265 (`highestNonce` ignores refused rows)

**Description:** A refused row gets `state='refused'`, its spend-ledger rows are deleted, and its nonce is reused by the next send (pipeline.test.ts:239-252 asserts this). `status()` of such a row then works like this:

- no `done` member, no receipt;
- `minedNonce <= nonce`, so not "replaced";
- `latest = family.filter(non-refused).at(-1) ?? original`, which is the refused row itself;
- simulation passes and `known()` is false.

So `status()` returns `"dropped"`, which `replace()` accepts. For a speed-up, `replace()` then:

- re-signs the refused transaction's to/data/value at `original.nonce`;
- checks limits with `spends = store.spendsOf(original.id)`, which is now `[]`. So it never steps up, even when the value is above the per-transaction limit;
- records the replacement with `spends: []`.

The amount therefore leaves the wallet without ever counting toward the 24-hour total. The editor hides the button for refused rows (transactions.tsx:78), but the API route does not check, and ADR-0019 treats a session as the attacker.

**Failure scenario:**

1. Transfer A (1.5 ETH, above the per-transaction limit, approved with the password) is refused with "insufficient funds".
2. Later, on the same session, `POST /api/v1/transactions/<A>/speed-up`.
3. The dialog needs only a click, which the session can send itself with the digest from `GET /api/v1/confirmations`.
4. A's 1.5 ETH is sent and never counted.

If transfer B has since taken A's nonce and is still pending, the speed-up's fees are at least 112.5 % of A's and at least the market fee, so it can replace B in the mempool. B's run then fails with "Another transaction from this wallet used the same nonce."

**Fix:** In `replace()`, refuse when the original (or every non-refused member) is `refused`, and treat `refused` as final in `status()`. Compute a speed-up's limits from the replacement's own `value`/`data` (store spends and approval per row, not per original). Check the original's state in the route too.

### R3. The daily limit can be exceeded by concurrent sends — Medium — CONFIRMED (by trace)

**Location:** apps/runner/src/tx/pipeline.ts:219-220 (the limits check, before the dialog), 249-300 (the ledger row is written only inside `withNext`, at `recordSigned`); apps/runner/src/tx/limits.ts:102-131.

**Description:** `limits.check` reads `spentSince(...)` before the confirmation dialog. The spend only reaches the ledger after approval, at signing. Nothing re-checks under the nonce lock. Any number of sends started together all see the same `spent` value, and each gets `stepUp: undefined`. `RunManager` allows several active runs, and a session can approve each pending confirmation through the API.

**Failure scenario:** With the default native limit (1 ETH per transaction, 5 ETH per day), start 10 runs that each send 0.9 ETH from the same wallet. All 10 pass the limits stage at spent=0 and open "confirm" dialogs. Approving all 10 signs 9 ETH within 24 hours, and the password is never asked.

**Fix:** Re-run `limits.check` inside `nonces.withNext` (per wallet and chain, so it is serialized) right before signing. If the verdict is now `stepUp` but the authorization's level is `confirm`, refuse and ask again. Alternatively, reserve the amount in the ledger when the dialog opens and release it on decline or failure.

### R4. Approvals never count toward the 24-hour limit — Medium — CONFIRMED

**Location:** apps/runner/src/runs/onchain.ts:185-186 (`spends: []`, `approval: {...}`); apps/runner/src/tx/pipeline.ts:638-644 (the approval is checked but not recorded); apps/runner/src/tx/pipeline.ts:299 (only `intent.spends` is journaled).

**Description:** An approval is checked against the per-transaction limit and `spent + amount <= perDay`, but it is never written to the spend ledger. Each approval re-grants the full amount to an arbitrary `spender`, who can then pull it.

**Failure scenario:** The token has a limit of 100 per transaction and 100 per day. The script (or a stolen session) runs approve(attacker, 100) every few minutes and the attacker calls `transferFrom` between them. Each approval passes with a click, so 100 × N per day leaves the wallet without the password.

**Fix:** Record approvals in the ledger. Either count the approved amount, or record "allowance granted" and count it against the daily total. Alternatively, require step-up for approvals to any spender other than known routers.

### R5. `settle()` can declare a landed transaction "replaced" when its RPC answers inconsistently, inviting a re-run (double send) — Low/Medium — PLAUSIBLE

**Location:** apps/runner/src/tx/pipeline.ts:324-343 (and the same order in `status()` at 383-392).

**Description:** "Replaced" is concluded from `minedNonce > nonce` plus two receipt lookups a few milliseconds apart. Behind a load-balanced public RPC (base-sepolia, sepolia, mainnet.base.org), `eth_getTransactionCount(latest)` can come from a backend that is ahead of the one answering `eth_getTransactionReceipt`.

**Failure scenario:**

1. The transfer lands.
2. The receipt lookup hits a lagging backend twice, while the nonce lookup hits an up-to-date one.
3. Every row is set to `replaced`, and the step fails with "Another transaction … can never land."
4. The user starts the script again (a new run, so `forStep` finds nothing) and sends the same funds a second time.

**Fix:** Before concluding "replaced", wait until the receipt is still missing after N confirmations or blocks past the nonce advance. Also check `getTransaction(hash).blockNumber`. Prefer an "unknown, check the explorer" outcome to a definite "replaced".

### R6. A refusal during a re-broadcast refunds the ledger for a transaction that may land — Low — PLAUSIBLE

**Location:** apps/runner/src/tx/pipeline.ts:352-353 and 657-675; apps/runner/src/tx/tx-store.ts:177-180.

**Description:** `#broadcast` marks a row `refused` (deleting its spends and freeing its nonce in `highestNonce`) whenever the state is still `signed`. That includes a row whose first broadcast got no answer but actually arrived.

**Failure scenario:**

1. The first send times out but reaches node A, so the row stays `signed`.
2. `settle` asks `known()` and gets false from lagging node B, so it re-broadcasts.
3. The transaction is mined in between, B answers "nonce too low", and the row becomes `refused` with its spends deleted.
4. The next loop finds the receipt and marks it confirmed. The spend no longer counts toward the daily limit.

**Fix:** Only classify "refused" on the first broadcast of a row. Later re-broadcast failures should never change the state or the ledger.

### R7. Swap resume can send an extra approval — Low — CONFIRMED (by trace)

**Location:** apps/runner/src/runs/onchain.ts:218-241.

**Description:** The approve decision uses the current allowance plus `forStep(seq 0)`. It does not check whether the swap (seq 1) was already sent.

**Failure scenario:**

1. On the first run the allowance was enough, so there was no approve, and the swap was signed and journaled.
2. The runner crashes, and the swap lands, using up the allowance.
3. On resume, `allowance < amountIn` and there is no seq-0 row, so the user is asked to approve `amountIn` to SwapRouter02 again.
4. Then the swap settles. If confirmed, a dangling allowance is left.

**Fix:** Check `forStep(runId, stepKey, SEQ.swap)` first. If it exists, skip straight to the swap's `send` (which resumes it).

### R8. write-paths.test.ts is a tripwire, not a guard — Low — CONFIRMED

**Location:** apps/runner/src/tx/write-paths.test.ts:35-67; apps/runner/src/tx/authorization.ts:54-62 and 99-105.

**Description:** The checks are substring regexes over `.ts`/`.tsx` files under apps/runner/src and packages. Any of these sidesteps them:

- an aliased import: `import { issueAuthorization as ok } …; ok(…)`
- bracket access: `keystore["signTransaction"](…)`, `Authorization["create"](…)`
- `const { signTransaction } = keystore`
- `eth_sendTransaction` (the `\b` before `sendTransaction` does not match after `_`)
- `.js`/`.mts` files, and `scripts/`

`Authorization.create` is a public static, so the "only the broker issues" invariant rests on this test alone.

**Fix:** Make issuance structural. Keep the issuer module-private (a closure) and hand it to `ConfirmationBroker` through the constructor in `create-context.ts`. Add an ESLint `no-restricted-imports` rule for `tx/authorization` and `keystore/sign-transaction` outside the allowed files. Scan every source extension.

### R9. A stolen session can mint more sessions that outlive its revocation, and can evict the user's tabs — Low — CONFIRMED

**Location:** apps/runner/src/http/sessions.ts:103-109 and 165-178; apps/runner/src/http/server.ts:141 and 143-149.

**Description:** `POST /session/invite` plus `claim` creates independent sessions. "Disconnect this tab" only forgets its own id, and there is no "end all sessions" short of deleting `sessions.json`. Creating 20 sessions evicts every legitimate tab, because the cap drops the least recently used. ADR-0018 says an invite "gives nothing a session did not already have", but it does give persistence.

**Fix:** Record the parent session on invited sessions and end the children with their parent. Add an "End all other sessions" action. Consider requiring the password for invites.

### R10. The kill switch can't be pressed from the editor, and doesn't stop re-broadcasts — Info — CONFIRMED

**Location:**

- apps/runner/src/create-context.ts:114: the only `trip()` in the runner, at shutdown.
- apps/runner/src/tx/pipeline.ts:182-188: resume happens before `#validate`.
- apps/runner/src/tx/pipeline.ts:352-353: re-broadcast.

**Description:** No route trips the shared `KillSwitch`. SECURITY.md lists "kill switch in the runner" as done. Once tripped, `settle()` still re-broadcasts journaled bytes. That is defensible, but it should be a documented choice.

**Fix:** Add an authenticated "kill" route (and a reset that needs step-up). Decide and document whether a tripped switch stops re-broadcasting.

### R11. Gaps in the digest and authorization model — Info — CONFIRMED

**Location:** apps/runner/src/keystore/keystore.ts (`signTransaction`: `to: transaction.to ?? from`, and `accessList` and `type` are not in the digest); apps/runner/src/tx/pipeline.ts:179-249.

**Description:**

- **Contract creation:** A contract-creation transaction (`to` undefined) would match an authorization approved for a self-send with the same data. The pipeline always sets `to` today, so this is latent.
- **Stale checks:** Simulation, balance and limits are evaluated before the dialog and never re-checked after approval (see R3). The line "Simulation: Succeeded" can be minutes old.
- **Native spend:** It comes from the `spends` each capability declares, not from `value`. A future capability that forgets `spends` would bypass the native limit.

**Fix:** In `signTransaction`, refuse a transaction without `to`, and include `type` and `accessList` in the digest. In the pipeline, require `spends` to include `{native, value}` whenever `value > 0`. Re-simulate after approval when the dialog was open longer than N seconds.

### R12. A refused step can never succeed on resume — Info — CONFIRMED

**Location:** apps/runner/src/tx/tx-store.ts:208-222; apps/runner/src/tx/pipeline.ts:182-187 and 346-351.

**Description:** `forStep` returns the refused row. `settle` then throws "The network refused…" on every resume of that run, so the run can only be re-run, not resumed. `forStep` also ignores whether a resumed graph still describes the same transaction (chain, to, amount): it reports the old one as the step's result.

**Fix:** Skip `refused` rows in `forStep`, and compare the intent with the journaled fields before treating it as a resume.

---

## Things I checked and found sound

- **One path to a signature:** `Keystore.signTransaction` calls `consumeAuthorization` before `withPrivateKey`. Authorizations are WeakSet-tracked, single-use, and bound to the digest (chain, from, to, value, data, gas, both fees). Replacements are also bound to the nonce. The keystore checks the address derived from `index` against `from`.
- **Approval flow:** `decide()` requires the echoed digest. Step-up runs `verifyPassword`, with the unlock throttle and `#exclusive`, then re-checks the request is still pending. The Require Confirmation block uses a random digest that can never match a transaction. Declining or aborting resolves to "no authorization".
- **Journal and resume:** sign → `recordSigned` → broadcast run synchronously under the per-wallet nonce queue, so a crash can't leave signed bytes unjournaled. Resume re-sends the same bytes and never signs again. Only the newest non-refused replacement is re-sent. "Already known" counts as sent, and "no answer" is kept separate from "refused". The engine does not retry a step once `beginIrreversible` has fired.
- **Replacements:** these share the original's nonce under `exclusive`, so only one can land. `minedNonce` is re-checked before signing. Two concurrent Speed ups produce identical bytes, which `recordSigned` refuses, or an underpriced replacement.
- **Amounts and approvals:** limit math uses bigints, keys are lowercased, and the rolling window is right. Changing a limit needs the password, and limits can only be set on fork/testnet. A token without a limit, or an approval at or above 2^255, always steps up. A landed Cancel releases its family's spends, and a reverted transaction stays counted. Swap approvals are exact-amount. Revoke goes through the full pipeline.
- **Networks and contracts:** mainnet is refused in `#validate`, there is no mainnet RPC config, and the RPC chain ID is verified (a mainnet URL configured as the fork is refused). Uniswap addresses record their source and are checked with `getCode` before use. Slippage is capped at 50 % and the deadline at 3600 s.
- **Sessions:** startup and invite codes are 256-bit, single-use and kept only in memory. The session store holds only SHA-256 hashes, compared with `timingSafeEqual`. Host and Origin are checked on every request, including WebSocket upgrades (answered on the raw socket). WebSocket tickets are single-use and expire after 30 s. There are no CORS headers, and bodies must be JSON.
- **No secret leaks:** `toSafeError` never echoes input (Zod errors name only top-level fields). Logs redact password, words, code, session, token and ticket, and drop the query string. RPC URLs are scrubbed from errors. Transaction views never include the raw bytes.
- **Restore:** the words must derive every saved wallet and the new password must be strong. Restore refuses when a vault exists and writes without overwriting. In the editor, the words stay in component state with autocomplete and spellcheck off.

---

## Response

I checked every finding against the code before changing anything, and all twelve were accurate. Ten
are fixed, R11 mostly (the re-simulation part is a documented decision), and R10 is documented,
with its button and API left to M6 as planned. Each fix has a test unless the row says otherwise.
For R3 and R5 I reverted the fix temporarily and confirmed that the new test fails without it.

| Finding                           | What changed                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Test                                                                                                                                      |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| R1 token described by the script  | `OnchainActions` reads every token's symbol and decimals from the chain (`tokenInfo`) and refuses a script whose description differs, or a token of another chain ("Pick the token again with a Token block"). Titles, lines, step-up reasons and swap results use only the chain's description. The dialog now shows each token's contract (or "native coin"), both tokens of a swap, and the router. A fully decoded call in the dialog is not done; the lines cover what is signed | `onchain.int.test.ts` R1: wrong decimals, a spoofed symbol, another chain ID → each refused before any dialog, nothing journaled          |
| R2 refused transaction revived    | `status()` reads `refused` when every member was refused, and `replace()` refuses that. A replacement is also refused if another transaction of ours holds the same nonce. Limits are checked again under the lock. The route relies on the pipeline, the one place every caller goes through                                                                                                                                                                                         | `pipeline.test.ts` R2: Speed up and Cancel of a refused transaction → refused, nothing signed, no dialog                                  |
| R3 concurrent sends and the limit | Limits are checked again inside the wallet's nonce lock, right before signing, where the ledger is certain until this transaction is recorded. If they now need the password but the approval was a click, nothing is signed ("Run it again to approve it with your vault password"). Replacements too                                                                                                                                                                                | `pipeline.test.ts` R3: six 0.9 ETH sends approved together → five sent, the sixth refused at `limits` (fails without the fix)             |
| R4 approvals not counted          | An approval's amount is recorded in the 24-hour ledger. The one exception is the swap's own exact approval of the verified router (`approvalSpentByNextTx`): the router can only pull tokens in a transaction the wallet sends, and that swap counts the amount itself                                                                                                                                                                                                                | `pipeline.test.ts` R4: approvals recorded, the swap's own not, the third approval steps up for the daily limit                            |
| R5 "replaced" from a lagging node | "Replaced" needs three looks in a row (one poll apart) that find the nonce used and no receipt. The message now says to check the explorer before running the script again                                                                                                                                                                                                                                                                                                            | `pipeline.test.ts` R5: receipts hidden for two lookups → confirmed, not replaced (fails without the fix). `FakeChain.hideReceiptLookups`  |
| R6 refusal on a re-send           | Only the first send of a row can mark it refused. A re-send's failure never changes the state or the ledger                                                                                                                                                                                                                                                                                                                                                                           | `pipeline.test.ts` R6: no answer, then "nonce too low" on the re-send → not refused, spend kept, confirmed when mined                     |
| R7 extra approval on swap resume  | The swap checks for its own journaled transaction (seq 1) first, and skips the approval when it exists                                                                                                                                                                                                                                                                                                                                                                                | No dedicated test: it needs a crash between the swap's signature and the approval check on a Base fork. The Uniswap fork tests still pass |
| R8 write-paths is a tripwire      | Authorizations are minted only by a module-private function, set in the class's static block. The public static `create` is gone. ESLint `no-restricted-imports` allows `issueAuthorization` only in the broker and `signWithKey` only in the keystore, which catches aliases and re-exports. The source test scans every JS/TS extension in `apps/`, `packages/` and `scripts/`, matches names rather than calls, and checks its own patterns against the review's bypasses          | `write-paths.test.ts`; ESLint probe with an aliased import and a re-export → both errors                                                  |
| R9 invited sessions persist       | An invited session records its inviter and ends with it, at any depth. An invite is refused instead of pushing another session out (only the printed link ends the least recently used). New "End other sessions…" in the Wallets tab (`POST /api/v1/session/end-others`, vault password). Invites still need only a session: ending the others needs the password, so a stolen session can be cut off                                                                                | `sessions.test.ts`: cascade (and after a restart), no eviction by invite, end-others; leak test: end-others `[401, 200]`                  |
| R10 kill switch                   | **Not built in M5.** The kill switch button and API are M6 deliverables. SECURITY.md no longer implies they exist. Decision, documented in SECURITY.md §3.5: a tripped switch stops new signatures but not re-sending bytes already signed and journaled (they may be in a mempool; abandoning them leaves a nonce gap)                                                                                                                                                               | —                                                                                                                                         |
| R11 digest gaps                   | The keystore refuses a transaction without `to`, of another type, or with an access list (none of these is in the digest). The pipeline refuses a transaction whose native `value` is above the native amount it counts toward the limits. **Not done:** re-simulating after approval. A stale simulation can only make the transaction revert and cost its fee; documented in SECURITY.md                                                                                            | `pipeline.test.ts`: native value not counted → refused at `validate`. The 10-sends anvil test had this gap itself and was fixed           |
| R12 refused step on resume        | `forStep` skips refused rows, so a resumed step signs again (after a new confirmation). A resume compares the journaled transaction with what the step asks for now (purpose, chain, from, to, value, and data except for swaps) and refuses a different one instead of reporting the old one                                                                                                                                                                                         | `pipeline.test.ts` R12 and "a resumed step that now asks for another transaction is refused"                                              |

The earlier test "a step that already signed never signs again" resumed with a different amount
and expected the old transaction back. That is exactly the R12 behavior the review flagged, so the
test now resumes with the same transaction, and a new test covers the different one.
