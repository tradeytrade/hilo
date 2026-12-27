# 0006. Amounts are bigint + decimals + token

- Status: Accepted
- Date: 2026-11-30

## Context

Token amounts span 0–78 digits with 0–18+ decimals. JavaScript numbers lose precision above 2^53
and cannot represent most decimal fractions exactly.

## Decision

- The `amount` pin carries `{ raw: bigint, decimals: number, token: TokenRef }`.
- JSON encodes `raw` as a decimal string.
- The `number` pin (JS number) is for counts, indices, percentages and seconds only. Turning a
  number into an amount requires an explicit node (e.g. _Amount_). `amount × number` uses exact
  decimal-string scaling and rounds down.
- Display formatting happens only at the UI edge.

## Consequences

- No float rounding in anything that is signed.
- Arithmetic helpers live in `@hilo/graph` with exhaustive tests.
