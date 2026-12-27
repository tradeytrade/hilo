# 0002. pnpm workspaces + Turborepo with internal TypeScript-source packages

- Status: Accepted
- Date: 2026-11-30

## Context

Hilo has two apps (editor, runner) and five shared packages. Shared code (graph, engine, nodes)
must run in both the browser and Node. Building every package to `dist/` adds watch processes,
stale-build bugs and source-map friction, with no benefit since nothing is published to npm.

## Decision

- pnpm workspaces (strict `node_modules`) + Turborepo for task orchestration and caching.
- Packages are **internal**: `exports` point at `src/*.ts` and consumers compile them (Vite for the
  editor, Vitest for tests, tsx in runner dev, esbuild for the runner build).
- Only `apps/editor` (Vite) and `apps/runner` (esbuild bundle, third-party deps external) build.
- Imports are extensionless (`moduleResolution: "Bundler"`).
- ESLint `no-restricted-imports` enforces the package dependency rules from ARCHITECTURE §2.

## Consequences

- No build step between editing a package and seeing it in an app or test.
- Packages cannot be consumed by plain `node` without a bundler. That is acceptable: nothing is
  published, and the runner is bundled.
- pnpm 11+ blocks dependency install scripts by default. Allowed ones are listed under
  `allowBuilds` in `pnpm-workspace.yaml` (e.g. `better-sqlite3` from M4).
