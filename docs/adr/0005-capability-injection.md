# 0005. Capability-injected nodes; simulation runs the same code

- Status: Accepted
- Date: 2026-11-30

## Context

The original spec gave each node a `run()` and a separate `simulate()`. Two implementations per
node drift apart, and a passing simulation would then say little about the real run.

## Decision

- Nodes never import viem, Node APIs or the keystore. They receive a `ctx` with capabilities
  (`wallets`, `chain`, `dex`, `safety`, `confirm`, `notify`, `vars`, `clock`).
- Simulation mode injects `SimulatedWorld` capabilities (in-memory ledger, deterministic prices and
  hashes). Real modes inject capabilities backed by `@hilo/chain` and the runner's pre-flight
  pipeline.
- `simulate()` is **optional**. A node overrides it only when its behavior cannot be modeled through
  capabilities.

## Consequences

- One code path per node, so simulation exercises the real node logic.
- Nodes cannot bypass pre-flight checks, because they never get a raw client or signer.
- `SimulatedWorld` must be realistic enough (balances, decimals, approvals, slippage) to be
  useful, so it is tested like production code.
