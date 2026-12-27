# Hilo — Architecture

> Status: **accepted** (Milestone 1). Each **[ADR-n]** marker links to a record in `docs/adr/`.

Hilo is a local-first, single-user, node-based editor for building crypto wallet automations.
You draw a graph of blocks connected by wires. A local runner executes the graph, in simulation
or against a real EVM chain, with keys that never leave the machine.

---

## 1. Goals and non-goals

**Goals**

- Visual, Blueprint-style scripting: execution wires for ordering, typed data wires for values.
- Safety first: `simulation → fork → testnet → mainnet`. Each mode is a strict superset of risk.
  Mainnet stays off unless `HILO_ENABLE_MAINNET=true`.
- One engine, two hosts. The same interpreter runs in the browser (simulation) and in the runner
  (real chains), so what you simulate is what executes.
- Every on-chain write is auditable: run → step → tx, with explorer links, persisted locally.
- Learning-friendly code: small modules, explicit types, readable errors.

**Non-goals (for v1)**

- Multi-user, accounts, auth providers, hosted backend, or cloud sync.
- Chain families other than EVM and Solana (ADR-0022, `SOLANA.md`).
- Arbitrary user code inside nodes. There is no `eval`, no expression language that executes JS,
  and no plugin loading.
- High-frequency trading or MEV strategies.

---

## 2. System overview

```
┌──────────────────────────── Browser (127.0.0.1) ────────────────────────────┐
│ apps/editor (React 19 + React Flow)                                         │
│  ┌──────────┐  ┌──────────────┐  ┌───────────┐  ┌──────────────────────┐    │
│  │ Palette  │  │ Canvas       │  │ Inspector │  │ Console / Run view   │    │
│  └──────────┘  └──────┬───────┘  └─────┬─────┘  └──────────▲───────────┘    │
│                 graphStore (zustand + zundo)               │ events         │
│                       │                                    │                │
│        ┌──────────────┴───────────┐        ┌───────────────┴──────────┐     │
│        │ Sim Worker (Web Worker)  │        │ RunnerClient (REST + WS) │     │
│        │ engine + nodes +         │        └───────────────┬──────────┘     │
│        │ SimulatedWorld           │                        │                │
│        └──────────────────────────┘                        │                │
└────────────────────────────────────────────────────────────┼────────────────┘
                                   Bearer token + Origin/Host checks │
┌────────────────────────── apps/runner (Node 26, 127.0.0.1) ───────▼────────────┐
│ Fastify API ─ WS event hub ─ Scheduler (node-cron) ─ Kill switch               │
│        │                                                                       │
│ RunManager ── engine + nodes ── RealCapabilities ──┬── Keystore (only key holder)
│        │                                           ├── PreflightPipeline       │
│        │                                           ├── NonceManager            │
│ SQLite (Drizzle): wallets, scripts, runs,          └── packages/chain (viem)   │
│ steps, txs, journal, limits, settings                     │                    │
└───────────────────────────────────────────────────────────┼────────────────────┘
                                                            ▼
                     Anvil forks (local)  ·  testnets  ·  (mainnet, gated)
```

### Package dependency rules

```
graph  ◄── engine ◄── nodes ◄──┬── apps/editor  (+ ui)
  ▲                            └── apps/runner  (+ chain)
  └────────── chain ◄──────────────┘
ui  (React only, no domain logic)
```

| Package        | Depends on             | Must not depend on                        |
| -------------- | ---------------------- | ----------------------------------------- |
| `@hilo/graph`  | `zod`                  | anything else in the repo, DOM, Node APIs |
| `@hilo/engine` | `graph`                | React, DOM, `node:*`, viem                |
| `@hilo/nodes`  | `graph`, `engine`      | React, `node:*`, `chain`, viem            |
| `@hilo/chain`  | `graph`, `viem`        | React, `engine`, `nodes`                  |
| `@hilo/ui`     | React, Radix, Tailwind | domain packages                           |
| `apps/editor`  | all except `chain`     | `node:*`                                  |
| `apps/runner`  | all except `ui`        | —                                         |

ESLint enforces these rules with `no-restricted-imports` per package. Nodes never call viem
directly. They talk to **capabilities** (§4.3), so the same node code runs against a simulated
world or a real chain.

All packages are **internal TypeScript-source packages**: `exports` point at `src/*.ts`, and
consumers (Vite, Vitest, tsx) compile them directly. Only the two apps have a build step. **[ADR-2]**

---

## 3. Graph model

### 3.1 Pins and value types

| Pin type  | Runtime value (TS)                                               | JSON encoding           | Color             | Notes                                 |
| --------- | ---------------------------------------------------------------- | ----------------------- | ----------------- | ------------------------------------- |
| `exec`    | — (control flow)                                                 | —                       | white, arrow      | Ordering only                         |
| `wallet`  | `WalletRef { id, address, label }`                               | object                  | orange `#f97316`  | Never contains key material           |
| `amount`  | `Amount { raw: bigint, decimals, token: TokenRef }`              | `raw` as decimal string | lime `#a3e635`    | Never a float **[ADR-6]**             |
| `number`  | `number` (finite)                                                | number                  | green `#22c55e`   | Counts, indices, percentages, seconds |
| `address` | `` `0x${string}` `` (40 hex digits; checksum checked in `chain`) | string                  | sky `#38bdf8`     |                                       |
| `chain`   | `ChainRef { chainId, key }`                                      | object                  | teal `#14b8a6`    |                                       |
| `token`   | `TokenRef { chainId, address \| "native", symbol, decimals }`    | object                  | indigo `#818cf8`  |                                       |
| `boolean` | `boolean`                                                        | boolean                 | rose `#f43f5e`    |                                       |
| `string`  | `string`                                                         | string                  | slate `#94a3b8`   |                                       |
| `txHash`  | `` `0x${string}` `` + chainId                                    | object                  | fuchsia `#f0abfc` | Renders as an explorer link           |

The colors from the mockup (wallet, number, chain, address, string) stay the same. The new types
get distinct hues, which M3 checks for contrast against the canvas.

**Connection rules.** A data output can connect to an input of the same type. It can also connect
through one of these **safe implicit conversions**, which the UI shows with a small conversion
dot on the wire:

| From → To                                           | Rule                                    |
| --------------------------------------------------- | --------------------------------------- |
| `number`, `boolean`, `address`, `txHash` → `string` | Formatting                              |
| `amount` → `string`                                 | Formatted with symbol, e.g. `5.00 USDC` |
| `wallet` → `address`                                | Takes `.address`                        |
| `token` → `address`                                 | Takes `.address` (rejected for native)  |

Any other conversion, such as `number → amount`, needs an explicit node (e.g. _Amount_, which
combines a number and a token). Exec outputs have **exactly one** outgoing wire. To fan out, use
_Sequence_. Exec inputs may have many incoming wires. Data inputs have at most one wire, and data
outputs may fan out freely.

### 3.2 Node kinds and execution semantics **[ADR-4]**

- **Pure** nodes have no exec pins. They are evaluated **on demand** when an impure node pulls
  its inputs, and memoized only for the duration of that single pull. This matches Blueprint:
  _Get Balance_ read twice in a loop gives fresh values.
- **Impure** nodes have exec in and out. When one executes, the engine resolves its data inputs
  (recursively pulling pure nodes), runs it, and **latches** its outputs. Downstream nodes that
  read an impure node's output see the value from its most recent execution.
- **Flow nodes** (Branch, Sequence, Repeat, For Each, Delay, Stop) are impure nodes that choose
  which exec output fires.
- **Loops are structural.** A loop body is the exec chain hanging from `Each`, and it ends when
  that chain has no further exec wire. Then the next iteration starts, and after the last one
  `Completed` fires. This is what the mockup draws (Wait has no exec output). **Exec cycles are
  therefore always invalid.** A wire back to an upstream node is rejected, which is stricter than
  "cycles only through loops" and removes a whole class of runaway graphs.
- **Inline literals.** An unconnected data input may carry a literal value edited in the node or
  the inspector (the mockup's _Transfer → Amount 0.01 ETH_). Required inputs must be wired **or**
  have a valid literal. **[ADR-14]**
- Each run has a step budget (default 10,000 node executions) as a last-resort runaway guard.

### 3.3 Graph JSON (schemaVersion 1) **[ADR-14]**

```jsonc
{
  "schemaVersion": 1,
  "id": "scr_01J…", // ULID
  "name": "Weekly DCA",
  "settings": { "requireConfirmation": true, "chainDefault": "base-sepolia" },
  "nodes": [
    {
      "id": "n_repeat",
      "type": "flow.repeat",
      "position": { "x": 232, "y": 22 },
      "config": { "count": 4 }, // validated by the node's zod config schema
      "literals": {}, // inline values for unconnected data inputs
      "ui": { "collapsed": false }, // presentation only; ignored by the engine
    },
    {
      "id": "n_transfer",
      "type": "action.transfer",
      "position": { "x": 656, "y": 150 },
      "config": { "waitForConfirmations": 1 },
      "literals": {
        "amount": {
          "raw": "10000000000000000",
          "decimals": 18,
          "token": { "chainId": 84532, "address": "native", "symbol": "ETH", "decimals": 18 },
        },
      },
    },
  ],
  "edges": [
    {
      "id": "e1",
      "from": { "node": "n_repeat", "pin": "each" },
      "to": { "node": "n_check", "pin": "exec" },
    },
  ],
  "comments": [
    {
      "id": "c1",
      "rect": { "x": 0, "y": 0, "w": 400, "h": 300 },
      "text": "Buy loop",
      "color": "amber",
    },
  ],
  "variables": [{ "name": "totalBought", "type": "amount" }],
}
```

- Parsing always goes through `parseGraph(json)`: zod schema → `migrate(fromVersion → current)` →
  semantic validation. Migrations are pure functions `v(n) → v(n+1)` with fixture tests.
- Reroute points are nodes of type `core.reroute`. They are pass-through, and their pin type is
  inferred from what they connect to.
- Presentation data (`position`, `ui`, `comments`) is kept separate from semantics, so the engine
  ignores it and diffs stay readable.

### 3.4 Validation (shared by the editor and the runner)

Validation returns `GraphIssue[]` with `{ severity, code, nodeId?, pinId?, message }`. Messages
are written for a human, e.g. _"Transfer › To is required: connect a Wallet or set a value."_

1. Schema-valid (zod), with known node types, and config valid per node.
2. At least one trigger. Each trigger is the root of a separate entry point, and the exec graph
   reachable from each trigger is acyclic.
3. Every required input is wired or has a literal, and every wire is type-compatible (§3.1).
4. Data dependencies are acyclic (pure-node cycles are rejected).
5. Impure outputs read downstream must come from a node that is guaranteed to have executed
   earlier on that path. Otherwise the result is a **warning** ("may be unset"), not an error.
6. Mode-specific checks: on-chain nodes are allowed in simulation, but mainnet runs require
   mainnet to be enabled plus a typed confirmation.

---

## 4. Node definition API

### 4.1 `defineNode`

```ts
export const transferNode = defineNode({
  type: "action.transfer",
  title: "Transfer",
  category: "actions",
  description: "Send native coin or an ERC-20 token from one wallet to another.",
  inputs: {
    exec: pin.exec(),
    from: pin.wallet({ label: "From" }),
    to: pin.wallet({ label: "To", accepts: ["address"] }), // also accepts a raw address
    amount: pin.amount({ label: "Amount" }),
    chain: pin.chain({ label: "Network", optional: true }), // falls back to script default
  },
  outputs: { exec: pin.exec(), txHash: pin.txHash({ label: "Tx hash" }) },
  config: z.object({ waitForConfirmations: z.number().int().min(0).max(20).default(1) }),
  sideEffect: "onchain-write", // "none" | "read" | "onchain-write" | "external"
  async run({ inputs, config, ctx }) {
    const tx = await ctx.chain.transfer({
      from: inputs.from,
      to: inputs.to,
      amount: inputs.amount,
      chain: inputs.chain ?? ctx.defaults.chain,
      confirmations: config.waitForConfirmations,
    });
    return { outputs: { txHash: tx.hash }, next: "exec" };
  },
});
```

- The `inputs`, `outputs`, and `config` types are **inferred**, so `run` is fully typed with no
  casts.
- `next` names the exec output to fire. Flow nodes return different names, e.g. `"yes"` / `"no"`.
  Loop nodes return the list of `iterations` up front. The engine journals that list, so a resumed
  run repeats exactly the same iterations, and it checks for cancellation between them.
- `defineNode` lives in `@hilo/engine`, because `run` receives the execution context. `@hilo/graph`
  owns the pins and the static part of a definition (`NodeSpec`). Nodes whose pins depend on their
  config (Sequence, Math, Compare, variables, Reroute) use `defineDynamicNode`.
- Simulation runs the same `run()` against `SimulatedWorld` capabilities. ADR-5 allows an optional
  `simulate` override; no v1 node needed one, so it is not implemented. **[ADR-5]**
- Metadata (`title`, `description`, pin labels, `sideEffect`, examples) generates
  `docs/NODES.md` via `pnpm docs:nodes`. CI fails if the file is stale.

### 4.2 Registry

`@hilo/nodes` exports a frozen `NodeRegistry` (`type → definition`). The editor builds the palette
and quick-add menu from it, and validation and the engine resolve types from it. Node type IDs are
namespaced (`trigger.*`, `flow.*`, `wallet.*`, `action.*`, `safety.*`, `data.*`, `output.*`,
`core.*`) and **never renamed**. A rename requires a graph migration.

### 4.3 Capabilities (the `ctx` object)

```ts
interface ExecutionContext {
  run: { id: RunId; mode: Mode; scriptId: string; stepKey: StepKey };
  defaults: { chain: ChainRef };
  signal: AbortSignal;
  log(level: LogLevel, message: string, data?: Record<string, Json>): void;
  wallets: WalletCapability; // list, create (derive next), balanceOf
  chain: ChainCapability; // transfer, approve, allowance, tokenInfo, estimateGas, waitForTx
  dex: DexCapability; // quote, buy, sell, price
  safety: SafetyCapability; // checkToken
  confirm: ConfirmCapability; // ask the user (modal) and await approval/rejection
  notify: NotifyCapability; // Telegram (or log in simulation)
  vars: VariableStore; // Set/Get Variable, scoped to the run
  clock: Clock; // now(), sleep(ms, signal); injectable for tests
}
```

| Mode                           | `wallets`                                                  | `chain` / `dex` / `safety`                                                   | `confirm`            | `notify`              |
| ------------------------------ | ---------------------------------------------------------- | ---------------------------------------------------------------------------- | -------------------- | --------------------- |
| simulation (browser or runner) | runner wallets (public data) or deterministic fake wallets | `SimulatedWorld` (in-memory ledger, fixed prices, deterministic fake hashes) | auto-approve, logged | log only              |
| fork                           | keystore                                                   | viem → the network's local Anvil fork                                        | modal                | real or log (setting) |
| testnet                        | keystore                                                   | viem → Base Sepolia / Sepolia                                                | modal                | real                  |
| mainnet                        | keystore                                                   | viem → mainnet (MEV-protected send RPC)                                      | **typed** modal      | real                  |

Capabilities in real modes enforce the **pre-flight pipeline** (§6.4). A node _cannot_ bypass it,
because it never receives a raw client or signer.

---

## 5. Execution engine (`@hilo/engine`)

Pure TypeScript with no DOM, no `node:*`, and no viem. The engine is deterministic given its
capabilities and clock.

### 5.1 Algorithm

```
startRun(graph, trigger, ctx):
  validate(graph) → abort with issues if any error
  emit run:started
  executeChain(trigger.out)

executeChain(execPin):
  node = target(execPin); if none → return            // end of chain (or end of loop body)
  checkAbort(); checkKillSwitch(); checkBudget()
  key  = stepKey(node, loopStack)                     // e.g. "n_buy@n_repeat#2"
  if journal.completed(key) → replay latched outputs, continue at recorded `next`
  inputs = resolveInputs(node)                        // pulls pure nodes recursively
  emit node:start
  result = withTimeout(withRetry(node.run(...)))      // retries only for RetryableError
  latch(node, result.outputs); journal.complete(key, result)
  emit node:success
  executeChain(node.out[result.next])
```

- **Events** form a discriminated union, each with `{ runId, seq, at }`: `run:started`,
  `run:invalid`, `node:start`, `node:success`, `node:error`, `node:retry`, `node:skipped`,
  `node:evaluated` (pure nodes), `log`, `confirm:requested`,
  `confirm:resolved`, `tx:submitted`, `tx:confirmed`, `tx:failed`, `run:finished`
  (`succeeded | failed | cancelled | killed`). The editor animates the wires between consecutive
  `node:start` events.
- **Cancellation** uses one `AbortController` per run. `Delay`, RPC waits, and confirmation
  prompts all honor `ctx.signal`.
- **Timeouts** default to 60 s per node and are configurable per node type and per instance.
  Waiting for the user to confirm is excluded. On-chain nodes get 10 minutes; Delay has no limit.
- **Retries** use exponential backoff with jitter (3 attempts, 500 ms base) and apply **only** to
  errors classified as `RetryableError` (RPC timeout, 429, connection reset). Anything that
  might have broadcast a transaction is never blindly retried (§5.2).
- **Kill switch** is a global flag checked before every step and inside capabilities before any
  send. Tripping it aborts all runs and disables the scheduler until it is reset.
- **Errors** are typed `HiloError { code, message, nodeId?, cause?, retryable }`, and `message`
  is safe to show in the UI.

### 5.2 Idempotent runs and resume **[ADR-9]**

- Every run has a `RunId` (ULID). Every step has a deterministic `StepKey` built from the node ID
  and the loop iteration path, so step 3 of the Repeat loop always has the same key.
- The runner keeps a **write-ahead journal** in SQLite: `step.started`, `tx.signed` (raw tx,
  hash, nonce), `tx.broadcast`, `tx.confirmed`, `step.completed` (latched outputs + `next`).
- On resume after a crash, the engine replays from the trigger. Completed steps return their
  journaled outputs without re-executing, so control flow is reproduced exactly. For a step with
  a `tx.signed` entry and no `tx.confirmed`, the runner **re-broadcasts the same signed bytes**
  (same nonce, same hash) or finds the receipt. It never signs a new transaction for that step.
  That makes double-sends impossible by construction.
- Re-broadcasting only helps if the signed tx can still succeed. Before resuming, the runner
  classifies every pending tx (§6.5). Txs that can no longer succeed (expired swap deadline,
  underpriced fee) block the resume until the user picks **Speed up** or **Cancel**. Both reuse the
  same nonce, so exactly one of {original, replacement} can ever land.
- A step's **inputs are journaled before it runs** and reused by retries and by a resume, so a
  changed balance or price can never turn an interrupted payment into a different one. Before
  anything irreversible, a capability calls `beginIrreversible()`; from then on the engine does not
  retry the step. Hosts must return the first result when a step repeats.
- A resume is refused if the script, trigger or mode changed since the run started.
- Resume is **manual** (a "Resume" action on an interrupted run in Run History) and never
  automatic.

---

## 6. Runner (`apps/runner`)

### 6.1 Process and network

- Fastify on `127.0.0.1:4317` (configurable) **only**. Startup refuses to bind to `0.0.0.0` or `::`.
- In production the runner serves the built editor, so it is same-origin. In development, Vite
  runs on `127.0.0.1:5173` and that origin is allow-listed.

### 6.2 Local auth **[ADR-7]**

- On startup the runner prints `http://127.0.0.1:5173/#code=…`: a one-time code that lives only in
  its memory (the fragment never reaches server logs). **[ADR-18]**
- The editor strips the fragment from the URL, exchanges the code once for a per-tab session
  (`POST /api/v1/session/claim`), keeps the session in `sessionStorage`, and sends
  `Authorization: Bearer …` on every request. The runner stores only session hashes.
- Every request must pass a **Host** check (`127.0.0.1:<port>` or `localhost:<port>`, which
  blocks DNS rebinding), an **Origin** check (allow-list; requests with a missing Origin are only
  allowed for non-browser clients presenting a session), and a constant-time session comparison.
- WebSocket: browsers cannot set headers on a WebSocket, so the editor first `POST`s
  `/api/v1/ws-ticket` (authenticated) and receives a single-use, 30-second ticket. It then opens
  `ws://…/api/v1/events?ticket=…`.
- CORS is closed by default and opened only for the dev origin.

### 6.3 Keystore **[ADR-8]**

- **Generation:** a BIP-39 24-word mnemonic from `crypto.getRandomValues` (via `@scure/bip39`,
  which viem already depends on). BIP-44 derivation `m/44'/60'/0'/0/i` via `@scure/bip32`.
- **At rest:** a vault file `keystore.dev.json` with `{ version, kdf: scrypt{N=2^17,r=8,p=1,salt},
cipher: aes-256-gcm{iv}, ciphertext, tag }`, using `node:crypto`. The header is bound as AAD,
  and the password is never stored.
- **Session:** `POST /keystore/unlock` with the password. Unlocked keys stay in runner memory and
  auto-lock after 15 minutes of inactivity (configurable), on kill switch, and on process exit.
- **Boundary:** the keystore exposes only `listAccounts()`, `deriveNext(label)`, and
  `signTransaction(walletId, tx)` / `signTypedData(…)`. No method returns a private key or the
  seed, except the words at creation and a **backup reveal** (password re-entry, then verify-words
  flow). The logger never sees bodies. Exact parameters: SECURITY.md §3 and ADR-0017.
- **Leak tests:** unit and integration tests run full scenarios with a fresh test mnemonic, capture
  every log line, API/WS payload, crash output and the database, and assert that no mnemonic word
  sequence, private key or seed appears in any encoding (SECURITY.md §5).
- **Fork chain-id isolation [ADR-10]:** each network's Anvil fork runs with a **custom chain ID**
  (`31337` for Base, up to `31341`), not the network's own. Signatures produced on the fork can
  therefore never be replayed on Base mainnet. Contracts that read `block.chainid` (EIP-712
  domain separators, Permit2, some bridges/oracles) can behave differently on the fork than on
  Base, so a Uniswap V3 swap at chain ID 31337 is covered by an integration test (M5).
- **Separate vaults:** a **development** vault for forks and testnets, and a **mainnet** vault with
  its own seed and password, made only on request (`Vaults`, ADR-0028). Practice keys and real-money
  keys never mix: a wallet signs only for its own vault's networks.

### 6.4 Pre-flight pipeline (every on-chain write)

```
validate inputs ─► build tx ─► simulate (eth_call / simulateContract)
   ─► gas: estimate + balance check (value + maxFee × gas)
   ─► limits: per-tx, per-day (rolling 24 h, per wallet+token), per-script
   ─► confirmation (node/script/mode policy; typed phrase on mainnet)
   ─► NonceManager.reserve ─► sign ─► journal(tx.signed) ─► broadcast
   ─► journal(tx.broadcast) ─► wait receipt (status check) ─► journal(tx.confirmed)
```

A failure at any stage throws a typed error that names the stage, e.g. _"Simulation reverted:
STF (insufficient allowance)"_. Nothing after a failed stage runs.

**As built (M5)**, in `apps/runner/src/tx/`:

| File               | Role                                                                                                      |
| ------------------ | --------------------------------------------------------------------------------------------------------- |
| `pipeline.ts`      | `TxPipeline.send` (the stages above), `settle` (receipt of the tx or a replacement), `status`, `replace`  |
| `authorization.ts` | One-use authorization bound to the digest of the approved fields; `consumeAuthorization` for the keystore |
| `confirmations.ts` | `ConfirmationBroker`: questions to the editors over the WebSocket, answers with digest (and password)     |
| `limits.ts`        | Spending limits per chain and token, checked against the spend ledger                                     |
| `nonce-manager.ts` | One queue per (chain, wallet); next nonce = max(pending from the RPC, highest journaled + 1)              |
| `tx-store.ts`      | `transactions` and `spend_ledger` tables: the journal of signed bytes and what they spend                 |
| `tx-chain.ts`      | The viem calls the pipeline needs; tells a node's refusal from no answer                                  |

Capabilities (`runs/onchain.ts`) build the call and hand it to the pipeline: transfer, approve
(exact amount), revoke, and the Uniswap V3 swap (QuoterV2 over the four fee tiers, SwapRouter02
`multicall(deadline, …)`, an exact approval first when the allowance is short). A swap's two
transactions have fixed positions in their step (approve 0, swap 1), so a resume finds each one.
The amount received is measured as the balance change at the receipt's block, and a shortfall of
more than 1 % from the quote is reported as a likely transfer fee.

### 6.5 Nonce manager and stuck transactions **[ADR-13]**

- One async mutex per `(walletAddress, chainId)`. The next nonce is
  `max(pending nonce from RPC, local high-water mark + 1)`.
- **Pending-tx classification.** Every journaled tx without a receipt is periodically (and on
  startup) put in one of these states:

  | State         | Detected by                                                                            | Default handling                           |
  | ------------- | -------------------------------------------------------------------------------------- | ------------------------------------------ |
  | `pending`     | in the mempool / known to the node, fee still competitive                              | wait                                       |
  | `dropped`     | unknown to the node, nonce not yet used, still valid                                   | re-broadcast the same bytes                |
  | `underpriced` | `maxFeePerGas` < current base fee (or the node rejects it as underpriced)              | block, offer **Speed up**                  |
  | `doomed`      | `eth_call` of the same tx at `latest` reverts, e.g. a swap whose `deadline` has passed | block, offer **Cancel** (Speed up hidden)  |
  | `replaced`    | the nonce was consumed by a different hash (ours or external)                          | mark the step failed, show which tx landed |
  | `confirmed`   | receipt found                                                                          | normal path                                |

- **Speed up** (replace-by-fee): the same tx with the same nonce, re-signed with
  `maxFeePerGas` and `maxPriorityFeePerGas` each raised by ≥ 12.5 % (and at least to the current
  market), so nodes accept the replacement. It is re-simulated and goes through limits and
  confirmation again, because the fee is a new spend.
- **Cancel**: a 0-value self-transfer from the same wallet with the same nonce and bumped fees
  (21,000 gas). When it lands, the original can never execute. The step is marked `cancelled`
  and the run stops at that step, never silently continuing.
- Both actions are **explicit user actions** surfaced in Run History and on the step's node
  ("Speed up" / "Cancel"), with the fee delta shown. Every replacement is journaled as
  `tx.replacement.signed` with a link to the original hash. Whichever hash confirms first is the
  step's result.
- The scheduler and resume never replace a tx on their own.

### 6.6 Scheduler

- `node-cron` jobs for active scripts with a Schedule trigger, created on startup and on script
  save.
- `last_fired_at` is persisted. On startup, runs missed while offline are computed and shown as
  **"missed"** entries in Run History. They are never replayed.
- If a scheduled run would overlap with the same script still running, it is skipped and logged.

### 6.7 Persistence (SQLite + Drizzle)

The database `<dataDir>/hilo.db` uses WAL mode, with migrations via `drizzle-kit`.

| Table                         | Purpose                                                                                                           |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `settings`                    | key/value (limits, auto-lock, Telegram config without secrets, mainnet flags)                                     |
| `wallets`                     | `id, index, address, label, created_at` (public data only)                                                        |
| `scripts` / `script_versions` | current graph + autosave history (last N versions)                                                                |
| `runs`                        | `id, script_id, mode, chain_id, trigger, status, started_at, finished_at, error`                                  |
| `steps`                       | `id, run_id, step_key, node_id, status, inputs_json, outputs_json, attempt, timings, error`                       |
| `transactions`                | `id, run_id, step_key, seq, purpose, chain, wallet, from, to, nonce, hash, raw, fields, summary, state, replaces` |
| `journal`                     | append-only write-ahead log (§5.2)                                                                                |
| `spend_ledger`                | per-wallet/token spend records for limit enforcement                                                              |
| `schedules`                   | `script_id, cron, tz, last_fired_at, active`                                                                      |

`<dataDir>` is the per-user app data directory (`%LOCALAPPDATA%\Hilo` on Windows), outside the repo.
Secrets (the Telegram bot token, RPC keys) come from `.env` or the vault, never from SQLite.

### 6.8 API surface (v1)

`/api/v1`: `health`, `ws-ticket`, `keystore/{status,create,unlock,lock,backup}`,
`wallets` (list/create/rename, balances), `scripts` (CRUD, versions, import/export),
`runs` (start, cancel, resume, list, detail), `confirmations` (list; `:id` approve/decline with
the digest, and the password for step-up), `transactions` (list, status, `speed-up`, `cancel`),
`approvals` (list/revoke), `limits` (read; change with the password), `settings`,
`killswitch` (trip/reset).
zod validates all payloads, and the same schemas are shared with the editor client.

---

## 7. Chain and DEX layer (`@hilo/chain`)

- **Chain registry:** a typed config per chain with `key`, `chainId`, `name`, `nativeSymbol`,
  `explorer`, `rpcEnvVar`, `sendRpcEnvVar` (MEV-protected, mainnet), `isTestnet`, `isMainnet`,
  and DEX deployment addresses. Chains are grouped into **networks** (Base, Arbitrum, Optimism, Polygon,
  BNB Chain, Ethereum, Solana), each with a fork, testnet and mainnet version where Hilo has one
  (ADR-0024). Mainnets are used only with `HILO_ENABLE_MAINNET=true`, and need a provider RPC to write
  (`needsProvider`); a protected RPC, if set, is where they send (`sender()`, ADR-0028).
- **Addresses** for Uniswap V3 and, on BNB Chain, PancakeSwap V3 (quoter, router, factory, wrapped
  coin) are copied from each exchange's official deployment docs, with the source URL and access date recorded next to each
  entry. On startup and in CI integration, `verifyDeployments()` checks `getCode(address) !== "0x"`
  for each one.
- **DEX adapter interface:**
  ```ts
  interface DexAdapter {
    id: "uniswap-v3";
    quote(p: QuoteParams): Promise<Quote>; // tries fee tiers 100/500/3000/10000, picks best out
    buildSwap(q: Quote, p: SwapParams): Promise<TxRequest[]>; // [approve?, swap], exact-amount approve
    simulateSwap(q: Quote, p: SwapParams): Promise<SimResult>;
  }
  ```
  Slippage → `amountOutMinimum`, deadline → `block.timestamp + n`, native in/out via WETH wrap and
  unwrap (SwapRouter02 `multicall`).
- **Approvals** are exact-amount by default. Unlimited approval needs an explicit per-node config
  flag plus a setting. The revoke utility lists allowances from Hilo's own approval history plus
  on-demand `allowance()` checks, and sends `approve(spender, 0)`.
- **Token safety check:** the buy→sell round trip runs on an **ephemeral Anvil fork** (in fork
  mode, the existing fork with `evm_snapshot` / `evm_revert`). A throwaway account is funded with
  `anvil_setBalance`. The check measures the effective buy tax and sell tax, and flags sell reverts
  (honeypot), low pool liquidity, transfer limits, and owner powers detectable from bytecode or ABI
  (mint, pause, blacklist, setFee). It returns `{ score 0–100, verdict, buyTaxPct, sellTaxPct,
reasons[] }`. Testnet and mainnet checks also use a local ephemeral fork, so they never send
  anything.

---

## 8. Editor (`apps/editor`)

- **State:** `graphStore` (Zustand + `zundo`) holds nodes, edges, comments, and variables, and is
  the undo/redo history. Selection and viewport are excluded from history. Separate stores hold
  `uiStore` (panels, theme, console height), `runStore` (events → per-node status/IO), and
  `runnerStore` (connection, wallets, balances).
- **React Flow 13** with custom node components generated from the registry. Handles are styled
  by pin type, and `isValidConnection` reuses `@hilo/graph`'s compatibility function, so the UI
  and the engine can never disagree. Custom edges add a type color, a conversion dot, and a
  flowing-dash animation while the run is on that path. Reroute and comment frames are custom node
  types. **[ADR-16]**
- **Connecting** replaces a wire that cannot coexist (one per exec output, one per data input), as in
  Blueprint. A refused wire says why.
- **Simulation** runs in a **Web Worker** (engine + nodes + `SimulatedWorld`). Events are posted
  to the main thread, so a long simulation never freezes the canvas.
- **Quick-add:** Space, double-click, or dropping a wire onto empty canvas opens a fuzzy-search
  menu (`fuse.js`). When opened from a dropped wire, it is filtered to compatible nodes and
  auto-connects.
- **Clipboard:** copy puts `{ "hilo/fragment": 1, nodes, edges }` JSON on the system clipboard,
  so paste works across scripts and windows. Pasted IDs are regenerated.
- **Autosave:** debounced (1 s). M3 saves to IndexedDB, and M4 switches to the runner with
  IndexedDB as an offline fallback. Each save carries a version number, and the last write wins
  with a conflict toast.
- **Design tokens** come from the mockup palette (graphite `#16171a`/`#1f2024`/`#26272c`, category
  colors, IBM Plex Sans/Mono) on a 4/8 px scale. An audit of the mockup found failing contrast:
  white text on the amber, orange, and green headers (about 2.2–3:1), the green Run button, and
  console timestamps. The tokens fix this with darker header fills or dark ink so every text pair
  is ≥ 4.5:1. A token test computes these ratios in CI.

---

## 9. Security summary

The full threat model goes in `docs/SECURITY.md` (Milestone 1 draft, extended in M4–M6).

**In scope:**

- other local processes and websites talking to the runner (token + Host/Origin + localhost bind)
- key exfiltration via logs and API (boundary + leak tests)
- accidental mainnet spend (gate + typed confirm + limits)
- double-send (journal + same-bytes rebroadcast)
- malicious tokens (safety check, exact approvals)
- malicious graph JSON (zod, no eval)
- cross-chain signature replay from the fork (custom chain ID)

**Out of scope:**

- a compromised OS or user account
- malware with the same user privileges while the vault is unlocked
- memory forensics (JS cannot reliably zero memory, and the doc says so)
- RPC providers lying about state (mitigated only partially, by simulation)

---

## 10. Testing strategy

| Layer  | Tooling                   | What                                                                                                                        |
| ------ | ------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| graph  | Vitest                    | schema, migrations (fixtures), compatibility matrix, validation messages                                                    |
| engine | Vitest + fake clock       | ordering, branches, nested loops, cancellation, timeouts, retries, kill switch, journal replay/resume; coverage gate ≥ 90 % |
| nodes  | Vitest                    | every node in simulation mode, through the public `defineNode` contract                                                     |
| chain  | Vitest + Anvil            | transfer, approve, buy, sell, safety on a normal token, plus test tokens deployed in-test (10 % tax, sell-revert honeypot)  |
| runner | Vitest + `fastify.inject` | auth (token/Host/Origin/ticket), keystore crypto round-trip, leak test, limits, scheduler missed-run logic                  |
| editor | Vitest + Testing Library  | stores, connection rules, quick-add filtering                                                                               |
| E2E    | Playwright                | drag-and-drop a graph, simulate, assert console lines + node status badges                                                  |

CI (GitHub Actions) runs `lint`, `typecheck`, `test`, and `build` on every push. A second job
installs Foundry (`foundry-rs/foundry-toolchain`) and runs the Anvil integration suite. Each
EVM network has its own fork job. Forks read from the `<NETWORK>_RPC_URL` secret, or from the network's
public RPC when the secret is absent.

---

## 11. Decision log (to be written as ADRs in Milestone 1)

| ADR | Decision                                                                                                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Record architecture decisions (MADR-lite format)                                                                                                                                         |
| 2   | pnpm workspaces + Turborepo; internal TS-source packages; only apps build                                                                                                                |
| 3   | **TypeScript 6.0.x, not 7.x.** typescript-eslint 8.74 (latest) supports TS `<6.1`, and type-aware strict linting is a project requirement. Revisit when typescript-eslint supports TS 7. |
| 4   | Blueprint execution model: pure-on-demand, latched impure outputs, structural loops, no exec cycles                                                                                      |
| 5   | Capability-injected node execution; simulation = same `run()` + `SimulatedWorld`                                                                                                         |
| 6   | Amounts are `bigint` + decimals + token; JSON strings; no floats for money                                                                                                               |
| 7   | Runner-only key custody; local auth via token, Host/Origin checks, WS tickets                                                                                                            |
| 8   | Keystore: BIP-39/44 via @scure, scrypt + AES-256-GCM via `node:crypto`, vault in app data dir                                                                                            |
| 9   | Idempotent runs: deterministic step keys + write-ahead journal + same-bytes rebroadcast                                                                                                  |
| 10  | Anvil fork uses a non-production chain ID (31337); `block.chainid`-dependent contracts may differ, swap covered by an integration test                                                   |
| 11  | React Flow 12.x (superseded by 16)                                                                                                                                                       |
| 12  | Validation and API schemas in zod 4, shared between runner and editor                                                                                                                    |
| 13  | Stuck transactions: classification, explicit Speed up (RBF) and Cancel (same-nonce self-transfer)                                                                                        |
| 14  | Inline literal values on unconnected data inputs (`literals` in graph JSON)                                                                                                              |
| 15  | Latest compatible dependency versions, with recorded holdbacks                                                                                                                           |
| 16  | React Flow 13                                                                                                                                                                            |
