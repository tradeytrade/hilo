# 0011. React Flow 12.x, not 13.x

- Status: Superseded by [0016](0016-react-flow-13.md)
- Date: 2026-11-30

## Context

`@xyflow/react` 13.0.0 was published on 2026-11-16, two weeks before Milestone 1. The editor is
the largest UI surface and depends heavily on React Flow's custom node, edge and handle APIs.

## Decision

Use the latest 12.x for Milestone 3. At the start of M3, re-evaluate 13.x by reading its migration
guide and changelog. Switch only if it brings something the editor needs and has had patch
releases.

## Consequences

- Stable, well-documented APIs and community examples.
- A later upgrade to 13 is a contained change inside `apps/editor`.
