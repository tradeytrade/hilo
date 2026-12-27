# 0009. Idempotent runs via step keys and a write-ahead journal

- Status: Accepted
- Date: 2026-11-30

## Context

If the runner crashes between signing and confirming a transaction, a naive resume could sign
and send it again: a double payment.

## Decision

- Each run has a ULID. Each step has a deterministic `StepKey` (node ID + loop iteration path).
- A SQLite write-ahead journal records:
  - `step.started`
  - `tx.signed` (raw bytes, hash, nonce)
  - `tx.broadcast`
  - `tx.confirmed`
  - `step.completed` (latched outputs + chosen exec output)
- Resume replays from the trigger. Completed steps return their journaled outputs without
  executing. A step with `tx.signed` but no receipt **re-broadcasts the same signed bytes**, and
  never signs a new transaction. When those bytes can no longer succeed, ADR-0013 applies.
- Resume is always a manual user action.

## Consequences

- Double-sends are impossible by construction: one step key ↔ one nonce ↔ at most one landed tx.
- Non-deterministic pure nodes (prices, balances) don't affect replayed control flow, because
  branch decisions are journaled.
