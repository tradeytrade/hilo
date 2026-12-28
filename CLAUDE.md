# CLAUDE.md — Hilo

Hilo is a local-first, single-user, node-based (Blueprint-style) editor for EVM and Solana wallet
automations. A local runner executes graphs in `simulation → fork → testnet → mainnet` modes.
Everything (UI, code, comments, docs, commits) is in **English**.

Read first: `docs/ARCHITECTURE.md` (the design), `docs/PLAN.md` (milestones and current status),
`docs/adr/` (why things are the way they are), `docs/SECURITY.md` (rules you must not break).

## Current status

- **Milestones 1–6 are done.** `main` is the current state. The history before 2026-12-27 is in a
  private repository: this one starts with a single commit.
- **M7 (Solana, token creation, batch selling) is done** (ADR-0022 and
  ADR-0023). `docs/SOLANA.md` explains how Solana differs from EVM.
- **M8** has two parts (`docs/PLAN.md`): more EVM networks (ADR-0024), then three tracks:
  the bug bash, mainnet and auto-signing (ADR-0028: mainnet sending and auto-signing work), and the
  docs.
- Open decisions, known gaps and the owner's working rules are in `docs/PLAN.md`, "Current state".
  Read it before starting anything. Past security reviews and their responses are in
  `docs/reviews/`.

## Project direction (from the owner, 2026-12-17)

- **Professional quality is the standard:** clean architecture, strong typing, good tests, CI,
  polished UX and clear docs.
- **Priorities: features, UX, performance and developer experience.**
- **Security is proportionate, not the focus.** What is built (keystore, confirmations, spending
  limits, schedule grants, kill switch, leak tests, `write-paths.test.ts`) is enough: keep it
  working and never weaken it. Do **not** add new security layers, extra confirmation steps or
  independent security reviews unless the owner asks, or a change touches key handling or mainnet.
  The safety rules below still apply in full.
- Keep reporting your own mistakes, and keep every commit passing the checks.
- The Token Safety Check is done for now; no further work on it unless asked.

## Commands (run from the repo root)

| Command                  | What it does                                                                                  |
| ------------------------ | --------------------------------------------------------------------------------------------- |
| `pnpm install`           | Install everything (pnpm 12; Node 26)                                                         |
| `pnpm start`             | Runner + editor (+ `--fork [base,arbitrum,…]`, `--solana [plain]`), opens browser signed in   |
| `pnpm dev`               | Editor on http://127.0.0.1:5173 + runner on 127.0.0.1:4317 (Turbo)                            |
| `pnpm check`             | lint + format check + typecheck + unit tests + build (run before commits)                     |
| `pnpm verify`            | typecheck + unit tests per package, cached by Turbo (what the hook runs)                      |
| `pnpm lint` / `lint:fix` | ESLint (type-aware, strict, zero warnings)                                                    |
| `pnpm format`            | Prettier write                                                                                |
| `pnpm typecheck`         | `tsc` per package via Turbo                                                                   |
| `pnpm test`              | Unit tests (`unit` + `unit-dom` Vitest projects)                                              |
| `pnpm test:coverage`     | Unit tests with v8 coverage                                                                   |
| `pnpm test:integration`  | `*.int.test.ts`, starts real `anvil` processes                                                |
| `pnpm test:e2e`          | Playwright on its own ports (5183/4327); screenshot in `artifacts/`                           |
| `pnpm build`             | Editor (Vite) + runner (esbuild bundle → `apps/runner/dist/main.js`)                          |
| `pnpm docs:nodes`        | Regenerates `docs/NODES.md` from the registry (`check` fails if stale)                        |
| `pnpm docs:images`       | Follows docs/TUTORIAL.md in the app; retakes the pictures in `docs/assets/`                   |
| `pnpm demo:weekly-dca`   | Simulates the mockup script and prints its events                                             |
| `pnpm demo:vault`        | Vault → backup check → two wallets → fund on a local chain → balances                         |
| `pnpm demo:swap`         | Base fork: buy USDC with ETH, sell half back, print confirmations/history                     |
| `pnpm demo:safe-buy`     | Base fork: schedule Safe Buy with Check every minute; honeypot refused                        |
| `pnpm demo:auto-signing` | Local chain: a rule signs, asks above it, and resumes after a restart                         |
| `pnpm demo:solana`       | Solana fork: SOL and USDC transfers, a Jupiter buy, a crash and resume                        |
| `pnpm demo:launch`       | Solana fork: create, launch, graduate, sell a batch, two bundles                              |
| `pnpm build:test-tokens` | Recompile `contracts/` (forge) into `packages/chain/src/testing/test-token.ts`                |
| `pnpm demo:networks`     | Five EVM forks: buy and sell on each network's exchange (or name some)                        |
| `pnpm demo:mainnet-ui`   | Mainnet vault, mode, run (no chain) and dialog on a runner that reaches no chain; screenshots |
| `pnpm fork [names]`      | anvil forks, one port each (default Base, 31337 on :8545; `--plain`: empty chain)             |

Single package: `pnpm --filter @hilo/<name> <script>`. Single test file:
`pnpm exec vitest run path/to/file.test.ts`.

## Checks (every commit must pass `pnpm check`)

- **Pre-commit hook** (`.husky/pre-commit`): lint-staged (ESLint + Prettier on staged files), then
  `pnpm verify`. A failure blocks the commit. Turbo caches each package's `typecheck` and
  `test:unit`, so only changed packages and their dependents run again (about 0.5 s when nothing
  changed, about 30 s for everything). Never skip it with `--no-verify`.
- The hook checks the working tree, not exactly the staged content. Run `pnpm check` before
  committing anyway: it also builds and checks generated docs.
- **CI, job `commits`** (`.github/workflows/ci.yml`): on a pull request it checks out each commit,
  oldest first, and runs `pnpm verify` on it; the PR fails if any commit fails. The `check` job runs
  the full `pnpm check` (with coverage) on the newest commit. A failing commit in the middle has to
  be fixed by rewriting the branch, not by adding a fix on top.
- Chain commands with `&&`, never `;`, when a commit depends on a check passing.
- Each package's `test:unit` runs the root Vitest config filtered to its folder; `pnpm test` still
  runs everything in one go.

## Layout and dependency rules

```
apps/editor   React 19 + Vite 8 + Tailwind 4 + React Flow 13
apps/runner   Node 26 + Fastify 5, loopback-only; holds keys (M4+)
packages/graph   pin types, graph schema, validation — depends only on zod
packages/engine  interpreter + events — depends on graph; NO React/viem/Node APIs
packages/nodes   node definitions + registry — graph, engine; NO viem/Node APIs
packages/chain   viem layer, chain registry, DEX adapters, anvil test helpers
packages/ui      design tokens (tokens.css) + shared React components
```

ESLint enforces these boundaries (`no-restricted-imports` in `eslint.config.js`). The pure packages
also have `types: []`, so Node globals don't even typecheck there.

### Editor (`apps/editor/src`)

```
document/     the open script: doc-store (Zustand + zundo), connection rules, clipboard, issues
canvas/       React Flow: flow-store mirrors the document, block/comment/reroute/wire views, quick-add
run/          simulation in a Web Worker, run-store (per-block status, console, history)
persistence/  scripts in IndexedDB, autosave, import/export
shell/        top bar, palette, inspector, console, cheatsheet
```

- The document (`Graph`) is the source of truth. One store action = one undo step. The flow store keeps
  positions while dragging and writes them back once, when the drag ends.
- Unchanged elements keep their identity in the flow store, so only changed blocks re-render. Keep
  selectors returning primitives or cached values; `e2e/performance.spec.ts` guards this.

## Conventions

- TypeScript 6.0 strict + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`. No `any`,
  no non-null assertions outside tests, explicit return types on exports.
- Internal packages export TS source (`exports: "./src/index.ts"`). **Imports are extensionless.**
- One concept per file. Tests sit next to the code: `foo.ts` + `foo.test.ts`. Integration tests
  are `*.int.test.ts`.
- Errors shown to the user must be human-readable and say what to do.
- A script picks a **network** (`NETWORKS` in `packages/graph/src/networks.ts`); the mode picks its
  version (fork, testnet). Use `versionOf`, `scaledCoins`, `nativeToken` and `exchangeOn`: never write
  "ETH", "Uniswap" or a chain key where the network could be another one. `moveToChain` is the only
  way to change a script's chain.
- A new EVM network: entries in `chains.ts`, `networks.ts`, `stablecoins.ts`, `rpc-config.ts` and
  `v3-dex/deployments.ts`, a logo with its source, and a job in `integration.yml`. The suite in
  `networks.int.test.ts` covers it without changes (`HILO_FORK_NETWORKS=polygon` runs one).
- Money is never a float: `amount` = bigint + decimals + token (ADR-0006).
- A new node: one file in `packages/nodes/src/<category>/`, add it to `registry.ts`, add a simulation
  test to `nodes.test.ts`, run `pnpm docs:nodes`. Use `defineNode` (typed) unless pins depend on config.
- Anything irreversible in a capability must call `step.beginIrreversible()` first and return its
  first result when the same step repeats (ADR-0009).
- Nodes only talk to `ctx` capabilities, never viem or the keystore (ADR-0005).
- Every on-chain write goes through `TxPipeline` or, on Solana, `SolanaPipeline`
  (`apps/runner/src/tx/`). `write-paths.test.ts`
  fails if any other file signs, broadcasts, touches a key or issues an authorization, and ESLint
  (`SIGNING` in `eslint.config.js`) allows `issueAuthorization` only in the broker and `signWithKey`
  only in the keystore.
- Launchpads live in `apps/runner/src/tokens/` behind one interface and only **plan** writes; the
  instructions they build are checked against the interfaces in `packages/chain/src/solana/idl/`.
- Inside a Bundle a write is collected, not sent (`Origin.bundle`). A new Solana write goes through
  `SolanaPipeline.send`, `sendCreating` or `sendBatch`, so it works in bundles without extra code.
- Two vaults (ADR-0028): every wallet has a `vault`, and a chain's is `vaultOfChain`. Never sign for a
  chain with the other one. Mainnet is always available: a network works once its
  RPC is in `.env` (`needsProvider`). Keep friction low (the owner, 2026-12-28): one dialog per send, nothing
  typed but the password, and no warning text, banner or notice that only restates the obvious. Say facts
  (network, amount, fee, real errors), not cautions.
- The mainnet send path runs on a fork of every mainnet (`mainnet-path.int.test.ts`,
  `mainnet-solana.int.test.ts`): only there may a fork have a real chain ID, with random wallets that are
  thrown away. **Never send a real mainnet transaction**, not even a tiny one: that is the owner's to do.
- After a send, only an answer that proves a refusal (`RefusedError`) may free a transaction's nonce. Anything
  unclear means "it may have landed": settle it, and never sign again.
- Name a mainnet with `mainnetTag` ("Base · MAINNET") and the `mainnet` color, which nothing else uses.
- Capabilities describe tokens from the chain (`tokenInfo`), never from the script (M5 review R1).
- Signing without a dialog only through a policy (`apps/runner/src/policies/`, ADR-0028 §C): a schedule's
  grant or a rule. A rule matches what the bytes do (`facts.ts`), so a new write needs its facts there, with
  the token it buys if it buys one (`buys`). A scheduled run never steps up; what neither covers is refused.
- Templates live in `packages/nodes/src/templates/`; each must validate with no warnings and
  simulate as described (`templates.test.ts`). The one exception is what a template leaves for
  you on purpose (Safe Buy's token address, reported by the Token block until it is pasted).
- The Token Safety Check routes on **blocking** findings only; admin controls are warnings unless
  its option says otherwise (ADR-0021, amendment). The risk score is informational.
- Conventional commits (`feat:`, `fix:`, `test:`, `docs:`, `chore:`), enforced by commitlint.
  Husky runs lint-staged on pre-commit.
- Milestone work happens on a branch `m<N>/<name>` with **one PR per milestone** into `main`. The owner
  merges. Each milestone's final commit includes a demo
  script.
- Record hard-to-reverse decisions as a new ADR in `docs/adr/`, and update the README index there.
- Design colors live only in `packages/ui/src/tokens.css`. `tokens.test.ts` enforces WCAG
  contrast, so a failing test there means the color is wrong, not the test.

## Safety rules (non-negotiable)

- Never run anything against mainnet. Never use or ask for real private keys. Fork + testnets only.
- Never log or return keys/seed. Every on-chain write goes through the pre-flight pipeline.
- Don't hardcode contract addresses from memory. Use official deployment docs, record the source,
  and verify `getCode` on startup.
- Before using a library API, check the installed version's type definitions in `node_modules`.
- Don't kill processes by image name (`taskkill /IM node.exe`). Stop only PIDs you started.

## Gotchas

- React Flow's layer must come before Tailwind's (`@layer` line in `index.css`). A second `<Background>`
  needs `bgColor="transparent"`. Its rectangle after a box select swallows clicks (xyflow 6156);
  `index.css` disables it. Selecting a node raises it by 1000, so comment frames sit at -1001.
- Component tests did not catch any of those: look at the screenshots in `artifacts/m3` after UI changes.

- `packages/engine/src/env.d.ts` declares the only host globals (AbortSignal, timers) the pure packages
  may use. Do not add DOM or Node types there.

- **TypeScript 7 is `latest` on npm, but we pin 6.0.x**: typescript-eslint supports TS < 6.1
  (ADR-0003). Don't "upgrade" it.
- **React Flow 13** (ADR-0016). Online examples and some of its own doc comments are still v12: check the
  installed types (`changes.applyTo(nodes)`, separate stores).
- **pnpm 12** uses `allowBuilds` in `pnpm-workspace.yaml` to permit install scripts. The old
  `onlyBuiltDependencies` is silently ignored. Add `better-sqlite3: true` when it arrives in M4.
- **Dependencies are on latest, with holdbacks listed in ADR-0015.** Upgrade one group at a time and run
  `pnpm check` + `pnpm test:integration` after each. pnpm refuses versions younger than one day.
- **Surfpool on Windows** loads OpenSSL 3 (`libssl-3-x64.dll`, `libcrypto-3-x64.dll`) without
  shipping it. It works from Git Bash only because Git's `mingw64/bin` is on PATH there;
  `surfpoolEnv()` adds that folder when spawning it from Node. Installed in `~/.surfpool/1.10.0/`.
- **Windows:** corepack can't write to `Program Files` without admin, so pnpm was installed with
  `npm i -g pnpm@12.25.1`. Foundry 1.10.1 is installed in `~/.foundry/bin` (not on PATH).
  `findAnvil()` looks there automatically, or set `ANVIL_PATH`.
- **Bash tool on this machine:** heredocs containing an apostrophe (`'`) fail to parse. Write such
  files with the file-writing tool instead.
- **commitlint** treats body lines like `graph: pin types` as footers (and applies the 100-char
  footer limit). Write such lists as `- graph: …` bullets.
- Radix `ToggleGroup type="single"` renders `role="radiogroup"` + `role="radio"` items (tests rely
  on this).
- The runner refuses any bind address other than `127.0.0.1` / `::1` (by design, tested).
- The Vite dev server proxies `/api` (and its WebSocket) to the runner with `changeOrigin`, so the
  runner's Host check passes; Vite's own host check (403 for foreign hosts) guards that hop.
- The runner prints `Open Hilo (this link works once): http://127.0.0.1:5173/#code=…` and a fresh
  link after each use (ADR-0018). A tab keeps its session in `sessionStorage`. E2E tests get the
  first code from `HILO_LINK_FILE`, then one invited code per page (`e2e/runner-data.ts`).
- A refused WebSocket upgrade must be answered on the raw socket after `reply.hijack()`, or the
  client hangs.
- `node -e` and `.cjs` template literals eat backslashes in the code they write (`\r\n` became
  newlines). Write code containing backslashes with the file tools.
- Vitest does not read `.env`. The integration project's setup (`vitest.integration-setup.ts`) takes
  only `SOLANA_MAINNET_RPC_URL` from it, so the mainnet-fork tests run locally instead of skipping.
- Before any integration test, `scripts/rpc-check.ts` asks each set `<NETWORK>_RPC_URL` which network it
  serves, and stops the run if it is another one. An unset one is not an error: check CI's skipped count.
- Fork tests read from `<NETWORK>_RPC_URL`, or the network's public RPC when it is unset or empty. On a
  fork, anvil's dev account has the network's real nonce, so test-token addresses change between runs.
- BNB Chain needs a gas margin of 40 % (`gasMarginPct`): pools change more between estimate and block.
- On Optimism and Base part of the fee pays for data on Ethereum (`data-fee.ts`). A fork does not
  charge it, so it is tested with a fake chain.
- Zustand selectors must not return a new array per call (`?? []`): React loops forever. Use a
  shared constant (`NO_POSITIONS`).
- The runner allows 20 sessions and each E2E page claims one: import `test` from `e2e/test.ts`, not
  from Playwright, so each page ends its session after its test.
- `Intl.DateTimeFormat(undefined, …)` follows this machine's Spanish locale: format UI dates with
  `"en-GB"`.
- React's lint forbids `Date.now()` during render: take it once in a `useState` initializer.
- `pnpm start` and the E2E tests run the **bundled** runner (`dist/main.js`, ADR-0027); `pnpm dev`
  runs the sources with tsx. A third-party package a `@hilo/*` package imports must also be a
  dependency of `apps/runner` unless the bundle includes it: the runner's build fails and names it.
