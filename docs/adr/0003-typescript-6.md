# 0003. TypeScript 6.0.x, not 7.x

- Status: Accepted
- Date: 2026-11-30

## Context

TypeScript 7 (the native port) is `latest` on npm. The project requires strict type-aware linting
(`typescript-eslint` `strictTypeChecked`). The latest typescript-eslint (8.74) declares a peer
range of `typescript >=4.8.4 <6.1.0`, because type-aware rules need the TypeScript JS compiler API.

## Decision

Pin `typescript@~6.0.3`. Revisit when typescript-eslint supports TypeScript 7.

## Consequences

- Type-aware lint rules work and are supported.
- `tsconfig.base.json` sets `types: []` and each package opts into `node` or `vite/client`
  explicitly. This also keeps the pure packages (graph, engine, nodes) from seeing Node globals.
