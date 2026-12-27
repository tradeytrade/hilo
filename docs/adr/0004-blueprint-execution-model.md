# 0004. Blueprint execution model

- Status: Accepted
- Date: 2026-11-30

## Context

Scripts are graphs with execution wires (order) and data wires (values). We need semantics that
are predictable, safe against runaway loops, and familiar from Unreal Blueprints.

## Decision

- **Pure** nodes (no exec pins) are evaluated on demand when an impure node pulls its inputs,
  memoized only within that pull.
- **Impure** nodes run when reached by an exec wire. Their outputs are **latched** and visible to
  later nodes.
- **Loops are structural**: a loop body is the exec chain hanging from `Each`, and it ends where
  the chain ends. **Exec cycles are always invalid.** This is stricter than "cycles only through
  loop nodes" and rules out unbounded graphs by construction.
- An exec output has exactly one wire (fan-out uses Sequence). Data outputs fan out freely.
- A per-run step budget (default 10,000) is a last-resort guard.

## Consequences

- Validation can reject cycles with a simple DFS over exec edges.
- "While" loops would need an explicit node with a bounded iteration count (none in v1).
- Reading an impure output from a node that may not have run yet produces a validation warning.
