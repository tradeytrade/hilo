# 0016. React Flow 13

- Status: Accepted. Supersedes [0011](0011-react-flow-12.md)
- Date: 2026-12-02

## Context

ADR-0011 chose React Flow 12 only because 13.0.0 (2026-11-16) was too new. It is now past the
two-week rule. The latest release, 13.0.3, is from 2026-11-23. Milestone 3 requires a graph of 200
nodes and 300 wires to pan, zoom and drag smoothly.

Evidence, read from the GitHub releases and issue tracker on 2026-12-02:

- **13.0.1 to 13.0.3** contain a README change, an arrow-key announcement fix, an EdgeToolbar
  z-index fix, and a documentation fix. No regression fixes to the core.
- **Open issues created since 2026-11-01:** 2. #6156 (the selection
  rectangle after a box select follows later selections; it swallowed clicks in our E2E tests, so
  `index.css` makes it click-through) and #6122 (shortcuts in pop-out windows; reported on 12.12.1, not our setup). No
  open issue carries the `bug` label. A low count after two weeks may also mean low adoption.
- **Breaking changes** are API renames and removals (`useStore` split, `NodeChangeset`,
  `NodeConnection`, `paneDragThreshold`, `onConnectEnd` coordinates, padding units). Hilo has no
  React Flow code yet, so there is nothing to migrate.
- **Gains:** nodes, edges, selection, connection and options live in separate stores with
  fine-grained subscriptions, panning avoids a full style recalculation, and the library is built
  with React Compiler. All of them help large graphs.

## Decision

Use `@xyflow/react` 13 (13.0.3 at the time of writing).

## Consequences

- Starting on 12 would have meant a migration later, for no benefit.
- Some doc comments in the 13.0.3 type definitions still show v12 calls such as `applyNodeChanges`,
  which is not exported. The types are correct: use `changes.applyTo(nodes)`.
- Its styles live in `@layer xyflow`, which must be ordered before Tailwind's utilities.
- Most online examples are still for v12. Check the installed types.
- If a blocking 13.x bug appears, going back to 12.12 is contained in `apps/editor/src/canvas`.
