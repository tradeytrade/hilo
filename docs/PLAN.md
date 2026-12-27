# Hilo — Milestone Plan

Each milestone ends with: green `lint` + `typecheck` + `test` + `build`, updated docs, a demo
script in the final commit message, and a stop for the owner's go-ahead.
Commits are small and use Conventional Commits.

## Current state (2026-12-27)

Read this first in a new session; it is meant to be enough without any earlier chat.

| Milestone               | State | Finished        |
| ----------------------- | ----- | --------------- |
| M1 Foundation           | Done  | 2026-12-02      |
| M2 Graph + Engine       | Done  | 2026-12-02      |
| M3 Editor               | Done  | 2026-12-02      |
| M4 Runner + Keystore    | Done  | 2026-12-05      |
| M5 On-chain actions     | Done  | 2026-12-06      |
| M6 Safety + Scheduling  | Done  | 2026-12-07      |
| M7 Phase A: Solana      | Done  | 2026-12-19      |
| M7 Phase B: tokens      | Done  | 2026-12-20      |
| M8 Part 1: networks     | Done  | 2026-12-21      |
| Removing wallets        | Done  | 2026-12-21      |
| Solana speed            | Done  | 2026-12-21      |
| M8 Part 2, Track 1      | Done  | 2026-12-22      |
| Track 2 A: vault reset  | Done  | 2026-12-22      |
| Track 2 B: mainnet      | Done  | 2026-12-27      |
| M8 Part 2, Track 3      | Done  | 2026-12-27      |
| Track 2 C: auto-signing | Next  | ADR-0028        |
| Track 2: review         | Then  | unlocks sending |

**This repository** became public on 2026-12-27 and starts with one commit. The work before that was done
in a private repository, so older pull requests and commits are not here.

**Next:** Part C (auto-signing rules, Review and resume), then one
independent review of Parts B and C with its fixes. **Sending
on mainnet stays locked in the code** (`apps/runner/src/tx/mainnet-lock.ts`) until that review is
done; only its PR unlocks it. The design is ADR-0028, approved 2026-12-22.

**Before sending is unlocked** (the owner, 2026-12-27): the review's PR runs the full mainnet path
on a local fork of **each** mainnet, with throwaway wallets: limits, the password threshold, the typed
network name, simulation, confirmation and receipt. Until now those rules are tested on fake chains
only. That PR also lists what a fork cannot prove. To design with it: this path needs forks that
answer with the real chain ID, which ADR-0010 refuses because their signatures are valid on the real
network. So: test-only code, new random wallets that never hold anything, and no route from the test
to a real RPC for sending.

**How work is done** (the owner's standing rules):

- One branch and one PR per milestone (`m<N>/<name>`); small follow-ups get their own small PR.
  The owner reviews and merges; wait for the go-ahead between milestones.
- Every commit passes `pnpm check`. The pre-commit hook enforces typecheck and unit tests, and CI
  checks every commit of a PR (see CLAUDE.md, "Checks").
- Each milestone ends with an exit demo script, a report of the session's own mistakes, and a
  5-minute manual checklist in the PR. An independent security review (`docs/reviews/`) only when
  the owner asks, or the milestone touches key handling or mainnet.
- Priorities are features, UX, performance and developer experience; security is proportionate
  (CLAUDE.md, "Project direction"). No new security layers or confirmation steps unless asked.
- Fork and testnets only; never mainnet, never real keys (`docs/SECURITY.md` §6).

**Open decisions** (the owner's to make):

- **Blocks that are off on mainnet** (Create Token, Mint To, Revoke Authority, Graduate Token,
  Bundle, and trades on a launchpad's curve). To turn one on: a mainnet deployment checked against
  official docs, its costs in the dialog, a test on a fork of the real program, and removing
  `offOnMainnet` from the node. Bundles also need a tip that is worth sending.
- Whether per-script spending limits are still wanted (see below).

**Known gaps** (built around, not forgotten):

- **Limits per script** (planned in M6) are not built. A schedule's grant budget limits what one
  script spends unattended, and per-wallet limits apply to everything.
- **A swap refused for its slippage limit on Solana** shows Jupiter's code (`0x1771`) instead of saying that
  the price moved.
- **Speed up and Cancel** exist in Run History, not on the action block itself (M5).
- **No re-simulation after approval on EVM forks and testnets** (M5 review R11): a stale simulation
  can only make the transaction revert and cost its fee. Solana and every mainnet simulate again.
- **Polygon has no free protected RPC** that Hilo knows of: without one of yours, a swap there goes
  to the public mempool, and the dialog says so.
- **Notification markers are never pruned** (M6 review R9): a few bytes per scheduled step in the
  `settings` table, kept because a finished run can still be resumed by hand.
- **Not yet tried for real:** scheduled runs on Base Sepolia (tested on the fork and with a fake
  chain) and Telegram with a real bot (tested against a stubbed API).
- The pre-commit hook checks the working tree, not exactly what is staged; CI's per-commit job
  checks the exact commits.

---

## Prerequisites (this machine: Windows 11, Node 26.14, Git 2.54)

| Need                     | Status     | Action                                                                                                                  |
| ------------------------ | ---------- | ----------------------------------------------------------------------------------------------------------------------- |
| Node 26 LTS              | ✅ 26.14.0 | pin in `.nvmrc` + `engines`                                                                                             |
| pnpm                     | ✅ 12.25.1 | installed with `npm i -g pnpm@12.25.1` (corepack needs admin on Windows); pinned via `packageManager`                   |
| Git repo                 | ✅ M1      | `.gitignore` is in the **first** commit                                                                                 |
| Foundry (anvil/forge)    | ✅ 1.10.1  | official Windows release in `~/.foundry/bin` (checksum verified). Not on PATH: tests find it there, or set `ANVIL_PATH` |
| Base RPC URL (read-only) | —          | needed from M4 for the Anvil fork (`BASE_RPC_URL` in `.env`); public endpoint or a free provider key                    |
| Testnet ETH              | —          | Base Sepolia faucet, needed from M5 for testnet runs                                                                    |
| GitHub remote            | ?          | CI workflows are written in M1 and run once a remote exists                                                             |

---

## M1 — Foundation

**Deliverables**

- `git init`. `.gitignore` covers `.env*` (except `.env.example`), `*.db*`, `keystore*.json`,
  `runner.token`, `node_modules`, `dist`, `coverage`, `.turbo`, `playwright-report`,
  `test-results`. Also `.gitattributes` (LF), `.editorconfig`, `.nvmrc`.
- pnpm workspace + `turbo.json` tasks: `build`, `typecheck`, `lint`, `test`, `test:integration`,
  `e2e`, `docs:nodes`.
- `tsconfig.base.json` with `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`,
  `verbatimModuleSyntax`, `noImplicitOverride`, and `noFallthroughCasesInSwitch`.
- Skeletons for `packages/{graph,engine,nodes,chain,ui}` and `apps/{editor,runner}`, each with
  `src/index.ts` and one real smoke test. The editor shows the app shell with design tokens. The
  runner serves `/api/v1/health` on 127.0.0.1 and refuses other bind addresses (tested).
- ESLint flat config: `typescript-eslint` strictTypeChecked + stylisticTypeChecked,
  `no-explicit-any`, `no-implied-eval`, a ban on `eval`/`new Function`, and per-package
  `no-restricted-imports` enforcing the dependency rules in ARCHITECTURE §2.
- Prettier, Husky + lint-staged (format + lint on staged files), commitlint
  (conventional).
- Vitest projects config, with a v8 coverage threshold ready for the engine.
- GitHub Actions: `ci.yml` (install → lint → typecheck → test → build, pnpm store cache) and
  `integration.yml` (Foundry toolchain → `anvil` smoke test: start local anvil, read the chain ID
  with viem).
- Docs: `CLAUDE.md`, `docs/ARCHITECTURE.md` (final), `docs/PLAN.md`, `docs/adr/0001…0012`,
  `docs/SECURITY.md` (threat model draft), `docs/NODES.md` (generated header), `.env.example`.

**Exit demo:** `pnpm i && pnpm lint && pnpm typecheck && pnpm test && pnpm build`, then
`pnpm dev` shows the editor shell and the runner health check.

## M2 — Graph + Engine (no UI)

- `@hilo/graph`: pin/value types, `Amount` math (parse/format/add/sub/mulByNumber with
  round-down), compatibility + conversion matrix, zod graph schema v1, a migration framework with
  a v0→v1 fixture, `validateGraph` with human-readable issues, and the `defineNode` + `pin.*` API
  with full type inference.
- `@hilo/engine`: interpreter (§5.1), typed event emitter, AbortSignal, per-node timeout, retry
  policy, kill switch, step budget, journal interface + in-memory journal, resume, and the
  `SimulatedWorld` capabilities (ledger, deterministic prices and hashes, fake clock).
- `@hilo/nodes`: all v1 catalog nodes defined and runnable in simulation (on-chain nodes go
  through simulated capabilities; Notify logs). Registry. `docs:nodes` generator → `NODES.md`.
- Tests: engine ≥ 90 % coverage (ordering, Branch, Sequence, nested Repeat/ForEach, Stop,
  Delay with fake clock, cancel mid-Delay, timeout, retry/backoff, kill switch, budget, resume
  without re-running completed steps). At least one simulation test per node. The mockup's
  "Weekly investment" graph runs as an end-to-end engine fixture.

**Exit demo:** `pnpm demo:weekly-dca` prints the event stream of the Weekly DCA
fixture in simulation.

## M3 — Editor

- App shell matching the mockup layout: top bar with the 4-mode switcher (Simulation · Fork ·
  Testnet · Mainnet, color-coded; Mainnet shows locked), chain badge, Save/Simulate/Run/Stop. Left
  palette (search, categories, drag-to-add, keyboard-operable). Right inspector tabs (Wallets ·
  Properties · Run History). Resizable bottom console.
- Canvas: snap grid, minimap, zoom controls, typed handles (exec arrow shape), colored bezier
  wires, conversion dots, invalid-target dimming while dragging, reroute points, comment frames,
  multi-select, and box-select.
- Quick-add (Space / double-click / wire-drop with compatible filter and auto-connect).
- Shortcuts: undo/redo, copy/paste/duplicate (cross-script via the clipboard), delete, F to frame,
  select all, Ctrl/Cmd+S, and a `?` cheatsheet.
- Inline validation badges with tooltips. Run is disabled when there are errors.
- Simulation in a Web Worker. Live view: active-node glow, flowing wires, status badges, and
  per-node input/output after a run. Console with timestamps and filtering.
- Autosave to IndexedDB. Export/import JSON (validated through `parseGraph`).
- Accessibility pass (focus rings, ARIA, contrast token test) and an optional light theme.
- Tests: store and connection-rule unit tests. Playwright E2E: drag nodes, wire them, simulate,
  assert the console and badges.

**Exit demo:** build the mockup's graph from scratch in the UI and simulate it.

## M4 — Runner + Keystore

- Fastify API (§6.8), auth (token/Host/Origin/WS ticket), and a WS event hub.
- SQLite + Drizzle schema and migrations, and the data dir.
- Keystore: create (24 words), backup reveal once + verify-words flow, unlock/lock, auto-lock,
  derive next wallet, labels. Leak test.
- Chain registry, the Anvil fork script (`pnpm fork` → anvil with `--fork-url $BASE_RPC_URL
--chain-id 31337`), and balances via viem.
- Editor: runner connection, wallet panel (labels, copy, explorer links, live balances per
  chain, New wallet), autosave to the runner, and runs executed in the runner with events over WS.
- Tests: `fastify.inject` auth matrix, keystore crypto round-trip + wrong password + tamper
  (GCM tag), leak test, balances against local Anvil.

**Exit demo:** create a vault, derive two wallets, fund them on the fork with
`anvil_setBalance`, and see the balances in the panel.

**Status: done** (2026-12-05). `pnpm demo:vault` runs the exit demo headless. Beyond
the plan: official BIP-39/32 vectors and anvil's own accounts as references, leak tests over a real
runner process (including crash output), unlock throttling, a backup check that keeps the wallets
closed, and an independent security review (`docs/reviews/m4-security-review.md`).

## M5 — On-chain actions

- `NonceManager`, `PreflightPipeline`, write-ahead journal in SQLite, receipt handling.
- Real capabilities: Transfer (native + ERC-20), Approve (exact), Buy/Sell via the Uniswap V3
  adapter (QuoterV2 fee-tier search, SwapRouter02, slippage, deadline, WETH wrap/unwrap).
  Deployment addresses come from the official docs and are verified on startup.
- Confirmation modal (action, from/to, amount, chain, gas estimate, simulation result; typed
  phrase for mainnet), and Run History with explorer links and resume for interrupted runs.
- Stuck-tx handling (ADR-13): pending-tx classification (pending / dropped / underpriced /
  doomed / replaced / confirmed), **Speed up** (same nonce, fees +≥12.5 %, re-simulated and
  re-confirmed) and **Cancel** (0-value self-transfer, same nonce) in Run History and on the node.
- Revoke approvals utility.
- Tests on the Anvil fork: transfer, approve, buy, sell, concurrent sends from one wallet (nonce),
  and crash-resume (kill the process after `tx.signed` → resume → exactly one tx on chain).
- Stuck-tx tests on Anvil (`--no-mining` / `evm_mine` control): an underpriced tx is sped up and the
  replacement lands; a swap whose deadline expired is classified `doomed` and cancelled; after a
  cancel, the original hash can never be mined.
- Chain-ID test (ADR-10): an end-to-end Uniswap V3 swap (quote → approve → swap → balances) on a
  Base fork running with chain ID 31337.

**Exit demo:** on the fork, buy USDC → token, then sell back, with confirmations and history links.

**Status: done** (2026-12-06). `pnpm demo:swap` runs the exit demo headless on a Base
fork (buy USDC with ETH, sell half back, print each confirmation and the history). Beyond the
plan: per-tab sessions and step-up with the vault password (ADR-0018, ADR-0019), restore from
words, a password strength check, a one-use authorization bound to the approved fields, a source
test that no other code path signs, and fork tests with taxed and honeypot tokens compiled from
`contracts/`. An independent security review found 12 issues; 10 are fixed (R11 mostly), and the
kill switch's button and API (R10) stay in M6 (`docs/reviews/m5-security-review.md`). One real
transfer ran on Base Sepolia. Not done: Speed up and Cancel on the node itself (they are in Run History), and
resuming a run after the editor tab was reloaded (the history lives in the tab).

## M6 — Safety + Scheduling

- Token Safety Check (round trip on an ephemeral fork, taxes, honeypot, liquidity, owner powers →
  score + reasons). Test tokens are deployed in-test: normal, 10 % tax, and sell-revert honeypot.
- Spending limits (per tx / day / script), with defaults and a settings UI.
- Schedule trigger with a human-readable cron editor, the scheduler, and missed-run reporting.
- Kill switch (UI + API), On Balance Change trigger (polling), and Telegram Notify (token from
  `.env`).
- Templates: Weekly DCA, Split Income, Sweep to Savings, Safe Buy with Check.
- `docs/SECURITY.md` completed.

**Exit demo:** schedule "Safe Buy with Check" every minute on the fork. The honeypot token is
rejected through the _No_ path, and the normal token is bought.

**Status: done** (2026-12-07). `pnpm demo:safe-buy` runs the exit demo headless on a
Base fork. Before M6: a crash-and-resume test for swaps (R7), and runs now execute only where the
selected mode says, with the console and history naming the place (Simulation, Fork, Base
Sepolia). Built: the Token Safety Check on a throwaway fork (ADR-0021), schedule grants that sign
within a scope without asking (ADR-0019, as built), the scheduler with missed runs, On Balance
Change, a cron editor in words, the Schedules tab, the kill switch button and API (R10), Telegram
notifications, spending limits that show what was spent and can be removed, and four templates.
Not done: limits **per script**. A schedule's grant budget limits what one script can spend
unattended, and the per-wallet limits apply to everything; a third layer for attended runs was
left out.

## M7 — Solana, token creation, batch selling

Two phases, each with its own design approval and PR. Mainnet stays disabled for both families.
Principle: composable primitives that users combine, rather than restrictions on what scripts may
do.

### Phase A — Solana foundation

**Design:** ADR-0022 (accepted 2026-12-17). **Status:** done
(2026-12-19). A transfer on Devnet was confirmed on
2026-12-19.

Steps, each with tests, every commit passing `pnpm check`:

1. **Spike.** Install the pinned Surfpool (with the owner's OK for the download) and verify the
   ADR's open points: an offline chain and a mainnet fork on Windows, Kit against it, Jupiter
   `/build` on the fork, and the cookbook derivation vector.
2. **Families in the graph.** `family` on chains and values (zod defaults keep old scripts valid),
   base58 addresses, Solana token and signature values, family inference and mixed-family errors
   in validation.
3. **Keys.** SLIP-0010 ed25519 with the spec's vectors, the cookbook vector and an independent
   cross-check; `family` on wallets; restore checks both families; ed25519 signing in the keystore.
4. **Chain layer.** Kit clients for `solana-fork` and `solana-devnet`; startup checks of the
   genesis hash and the program IDs; balances of SOL and SPL tokens (both programs).
5. **Pipeline.** `SolanaTxChain`:
   - build, compute limit and priority fee, simulate with balance changes;
   - an authorization without the blockhash;
   - a fresh blockhash and a second simulation before signing;
   - sign, journal, send, and confirm at the chosen commitment;
   - resume by signature status and expiry;
   - Speed up as sending again, Cancel as letting it expire.
6. **Capabilities.** Transfer SOL, SPL and Token-2022 (with ATA creation and rent in the dialog),
   Get Balance and Token per family, and Buy/Sell through the Jupiter adapter on the fork.
7. **Editor.**
   - Networks grouped by family; Solana wallets and balances.
   - Explorer links; the confirmation dialog's Solana lines.
   - The Solana `SimulatedWorld`.
   - The Weekly DCA on Solana template.
8. **Schedules and limits:** grants and spending limits for Solana, with balance-change checks.
9. **Docs and demo:** `docs/SOLANA.md`, then `pnpm demo:solana` (on the fork: two wallets, a SOL
   and an SPL transfer with ATA creation, a Jupiter buy, a crash and resume).
10. **Devnet:** give the owner their Solana Main address; once they fund it from the faucet, make
    one real transfer between their own wallets and report the explorer link.

**Exit:** the demo, integration tests on the local Surfpool chain, a report of the session's
mistakes, and a 5-minute checklist.

### Phase B — Token creation, launchpads, batch and multi-wallet execution

**Design:** ADR-0023 (accepted 2026-12-19). **Status:** done (2026-12-20).

Steps, each with tests, every commit passing `pnpm check`:

1. **Spike.** Settle the ADR's open points: DBC creation with a first buy and its migration, PumpSwap
   trades on the fork, pump.fun on devnet, free Irys devnet uploads. Record the results in the ADR.
2. **Lists in the graph.** `list<…>` pin types, values, conversions and validation; their look in the
   editor; Wallet List, Token List and Make List.
3. **For Each.** Scoped outputs in the engine, sequential and parallel modes, stop or continue on
   failure, journaled item failures and resume; progress and grouped console lines in the editor.
4. **New-account signing.** The keystore's one-step key for a mint, with a short independent review.
5. **Native tokens.** The provider interface, the local metadata store, Create Token (Token-2022 and
   SPL Token), Mint To and Revoke Authority.
6. **pump.fun.** Create with and without the creator buy, buy, sell and status.
7. **Routing.** Curve, graduating, PumpSwap or Jupiter in Buy/Sell and Get Token Price; the route in
   the dialog and history; Token Status; schedule grants for the new trades.
8. **Meteora DBC.** The second provider, with no change to the interface (or the change explained).
9. **Holdings and batches.** Token Holdings, one approval for several transactions, Sell Batch.
10. **Bundle.** Collecting, the single dialog, sending through Surfpool, retries and statuses.
11. **Simulation, templates and docs.** The new blocks in simulation mode, Create and Launch, Sell
    All Holdings, `docs/SOLANA.md`, `docs/NODES.md`.
12. **Demo:** `pnpm demo:launch`, on the fork: create and launch a native token; launch on pump.fun
    with a creator buy; graduate it and watch the route change; sell a batch with one failure; a
    two-wallet bundle that lands and one that fails as a whole.

**Tests the phase must have:**

| Required test                              | Where it runs                                                                  |
| ------------------------------------------ | ------------------------------------------------------------------------------ |
| Native creation, including revocation      | Offline local chain: minting after a revocation is refused by the chain itself |
| Launchpad creation, with and without a buy | Fork, for both providers                                                       |
| Launchpad buy and sell                     | Fork, for both providers                                                       |
| Graduation routing                         | Fork: curve, graduating and graduated, for the same token                      |
| Batch sell with successes and failures     | Fork, in both "continue" and "stop" settings                                   |
| A bundle that lands, and one that fails    | Fork, two wallets: every balance unchanged after the failure                   |
| Crash and resume                           | Parallel For Each, Sell Batch and Bundle, at each stage after signing          |

**Exit:** the demo, a report of the session's mistakes, and a 5-minute checklist.

## M8 — More EVM networks, then a bug bash

Two parts, each in its own PR. Mainnet stays disabled.

### Part 1 — Arbitrum, Optimism, Polygon and BNB Chain

**Design:** ADR-0024 (accepted 2026-12-20). **Status:** done (2026-12-21).

Steps, each with tests, every commit passing `pnpm check`:

1. **CI first.** Try the four public RPCs from GitHub with a small fork test per network, as one job
   each. It settles whether any secret is required. Find Arbitrum's official faucet list.
2. **The network table.** Networks with a fork, testnet and mainnet version; chain IDs, coins and
   scales; old scripts load unchanged.
3. **Chain layer.** RPCs, explorers, faucets, the V3 DEX table with PancakeSwap, fee tiers, the router
   cross-check, and the BNB gas margin.
4. **Runner.** Symbols, scaled limits and safety check, the OP Stack data fee, grants per network, and
   the new errors.
5. **Forks.** `pnpm fork` and `pnpm start --fork` with one or several networks.
6. **Fork suites** for every network, in CI.
7. **Editor.** Icons, the selector, moving a script to another network, wallets, schedules, limits and
   templates; simulation prices; screenshots reviewed at small sizes too.
8. **Docs and demo:** NODES.md, README, `.env.example`, and `pnpm demo:networks`, which buys and sells on
   all five EVM forks.
9. **Amoy:** give the owner an address, wait for the funds, make one real transfer, send the link.

**Exit:** the demo, a report of the session's mistakes, and a 5-minute checklist.

### Part 2 — The final polish, in three tracks

The owner widened part 2 on 2026-12-21: three tracks, one PR each, in this order.

**Track 1 — bug bash, polish and speed.** Use Hilo like a person with Playwright
and screenshots (every block and template, every mode, both families, schedules for 10+ minutes,
the kill switch, restarts, the runner going away, two tabs, token creation, batches, bundles,
prices and routes in the confirmation dialog); list every bug before fixing; fix in small
commits. Plus speed: budgets measured before and after (startup, first balances, panel switches,
opening a script, run start, 60 fps with large graphs), code-splitting, fewer re-renders,
virtualized long lists, skeletons, reduced motion, a faster runner start, nothing blocking on the
request path. Numbers in a table in the PR.

- Budgets: `e2e/timings.spec.ts` (production build) and `e2e/performance.spec.ts` (frames).
- The runner now starts from its bundle (ADR-0027): 2.5 s became 0.9 s.
- The two known flaky e2e tests: the For Each one was the script-session race fixed on 2026-12-21;
  the removal dialog moved because it was centred and grew when results came (anchored now).
- History lists the runner's runs (after a reload, scheduled ones, interrupted ones to resume).

**Track 2 — fresh start, mainnet and auto-signing.** Part A: "Reset development vault" in
Wallets (vault password and typed confirmation, shows what goes and the test balances first,
keeps scripts), tested on throwaway data only; the owner resets their own. Parts B (a separate
mainnet vault, mainnet networks, unmistakable UI, conservative defaults, real routing, stricter
schedules) and C (auto-signing policies, an "auto-approve everything" preset with caps and expiry,
a Settings page, indicators, a matched-rule line in history, pause on kill switch, lock or
restart, how grants relate) are designed first in one ADR and plan, for the owner's approval. A
short independent review of those paths before done. Never a mainnet transaction by us; the owner
does the first one, with our steps.

- **Part A (done, 2026-12-22):** `VaultReset` in the runner (`/api/v1/keystore/reset`), the dialog in
  Wallets, and an `unknown-wallet` problem for blocks whose wallet is gone. The owner reset their
  own vault on 2026-12-22.
- **Parts B and C (ADR-0028, accepted 2026-12-22):** `m8/mainnet` (steps 1 to 4), then
  `m8/auto-signing` (step 5), then the review (step 6): one PR at a time, each from an updated `main`.
  A constant in the code refuses every mainnet signature until step 6 is finished.
  1. **B1 mainnet vault:** `keystore.main.json` (`kind: "mainnet"`), create, back up, unlock,
     restore; the `vault` column on wallets; the keystore and the pipeline both refuse a wallet of
     the other vault; the reset of Part A narrowed to development records. Nothing on mainnet can be
     sent yet.
  2. **B2 networks:** writing RPCs from `.env` (provider required), chain proofs, `getCode` checks,
     Solana's blockhash rule per network; the mainnet default limits.
  3. **B3 UI:** the mainnet band and color (`--mainnet`, contrast tested), titles, console, dialogs,
     history, the two vaults in Wallets, mainnet-only wallet pickers.
  4. **B4 sending:** step-up threshold, the typed network name once per session, simulation repeated
     before signing, slippage cap, protected RPCs where configured (sources recorded), Jupiter with
     every venue on Solana mainnet; the blocks that stay off on mainnet say so. No mainnet schedules
     yet: they need step 5.
  5. **C policies:** the engine (grants become `schedule` policies), the `policies` table, matching,
     caps and ledger, 30 days for narrow rules and 7 for the rest, expiry warnings, keys held while
     active, pause on kill switch, lock and restart, Review and resume; the dollar cap
     of "Auto-approve everything" across wallets and networks, with its price sources; then mainnet
     schedules; the Settings dialog with Auto-signing; the indicator; "Matched rule" in history and the console.
  6. **Review:** a short independent review of the mainnet vault, the mainnet paths, the reset and
     the policy engine, with fixes; then the owner's first mainnet test with a tiny amount, from
     written steps. We never send on mainnet ourselves.
- **Later: token creation, launchpads and bundles on mainnet.** Off in the first mainnet version
  (ADR-0028 §B5). Before enabling them, each as its own opt-in with the owner's approval:
  1. **Metadata people can open.** Today the image and JSON are served from this computer only, so
     the owner must host them and paste the URI, or we choose an upload service (a cost, an account
     and a key, and something public that can't be taken back). Refuse a loopback URI on mainnet.
  2. **Current program interfaces.** pump.fun and Meteora change often: refresh the IDL fixtures,
     run the fork tests against that day's mainnet state, and check the programs on startup.
  3. **A dialog for something permanent:** the network name typed for every launch (not once per
     session), and what can't be changed afterwards (supply, authorities, name) in words.
  4. **Real costs:** rent, launchpad fees and the creator buy counted toward the mainnet limits, and
     a Meteora configuration account shown as its own cost.
  5. **Direct launchpad and PumpSwap trades:** tighter slippage and a protected sender, since these
     are the trades most often front-run.
  6. **Bundles through Jito itself:** its endpoint from the official docs, tip levels, and how often
     bundles land, which the fork can't prove (ADR-0023 §9). The owner tests first, with tiny amounts.
  7. **Automation:** launches keep needing someone present, unless the owner decides otherwise.
  8. A short independent review of these paths, like the one for the rest of mainnet.

**Track 3 — documentation and a professional repo.** Logo (light, dark, icon), README with badges
and a hero image, `docs/SETUP.md` for `.env`, a docs index and a 5-minute tutorial, CONTRIBUTING,
CODE_OF_CONDUCT, issue and PR templates, a SECURITY policy, CHANGELOG, a LICENSE (the owner
chooses), repo settings to change, and an audit of the repository and its history for secrets or
personal data before anything could be made public.

**Exit, each track:** what was done; what could not be, and why; the session's mistakes; a
5-minute checklist.
