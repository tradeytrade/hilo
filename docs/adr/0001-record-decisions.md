# 0001. Record architecture decisions

- Status: Accepted
- Date: 2026-11-30

## Context

Hilo is built across many sessions, by its owner and by AI assistants that start each session
without memory. Decisions that are not written down get re-litigated or silently reversed.

## Decision

Record each significant decision as a numbered ADR in `docs/adr/`, using Context → Decision →
Consequences. "Significant" means hard to reverse (schemas, key storage, library choices) or
non-obvious (anything a reasonable newcomer would do differently). `CLAUDE.md` points here.

## Consequences

- New sessions read `CLAUDE.md` → `docs/ARCHITECTURE.md` → relevant ADRs before changing things.
- Changing a decision means writing a new ADR that supersedes the old one.
