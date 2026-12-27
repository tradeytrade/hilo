# 0012. zod 4 schemas shared by runner and editor

- Status: Accepted
- Date: 2026-11-30

## Context

The graph JSON, node configs and API payloads cross trust boundaries (import from a file,
editor → runner). Hand-written type guards drift from the types they guard.

## Decision

- zod 4 is the single validation library. Schemas live next to their types: `@hilo/graph` for
  graphs and node configs, and from M4 an API schema module shared by runner and editor.
- Types are inferred from schemas (`z.infer`), not written twice.
- Every external input is parsed, never cast. No `eval` or dynamic code from user content.

## Consequences

- One source of truth for shapes and error messages.
- zod errors are mapped to human-readable messages before they reach the UI.
