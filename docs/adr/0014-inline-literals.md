# 0014. Inline literal values on unconnected data inputs

- Status: Accepted
- Date: 2026-11-30

## Context

The mockup shows values typed directly into blocks ("Transfer → Amount 0.01 ETH"). Requiring a
separate data node for every constant makes graphs noisy.

## Decision

- An unconnected data input may hold a literal. It is stored per node in `literals` in the graph
  JSON and validated with the pin type's schema.
- A required input is satisfied by a wire **or** a valid literal. A wire always wins over a
  literal.
- Literals are edited inline on the node (for compact types) and in the inspector.

## Consequences

- Smaller, more readable graphs, as in Unreal Blueprints.
- Literal schemas are part of the graph schema and covered by migrations.
