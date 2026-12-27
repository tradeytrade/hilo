# 0027. Run the bundled runner

- Status: Accepted (2026-12-21)
- Date: 2026-12-21

## Context

Track 1 of the final polish (M8 Part 2) asked for a faster runner startup. Measured on the owner's
machine, from spawn to "listening", median of seven:

| How it started                                 | Startup  |
| ---------------------------------------------- | -------- |
| `tsx src/main.ts` (what `pnpm start` ran)      | 2,471 ms |
| `node dist/main.js`, third-party code external | 1,749 ms |
| `node dist/main.js`, pure-JS packages bundled  | 913 ms   |

A CPU profile showed most of the time in loading modules, not running them. Node loads a package
file by file, and the runner loaded 2,084 files, 1,143 of them from viem (`viem/chains` imports
every chain viem knows). On Windows each file costs a stat, an open and a read.

Measuring also found that `node dist/main.js` did not start at all: the bundle inlines the `@hilo/*`
packages but left their third-party imports for `node_modules`, and `@solana-program/token` was a
dependency of `@hilo/chain` only, so the runner could not find it. Nothing ran the bundle, so
nothing noticed.

## Decision

- `apps/runner/build.mjs` bundles viem, ox and abitype, and anything imported from code it already
  bundles, at the version that code asked for. esbuild keeps only what Hilo uses. Everything else
  stays external, so native modules (better-sqlite3) and packages that load files at runtime
  (pino's transports, Fastify's plugins) work as before.
- The build checks that every import it leaves external resolves from `apps/runner`, and fails
  naming the package otherwise.
- `pnpm start` builds the runner (about half a second), then runs `dist/main.js` with
  `--enable-source-maps`. So do the end-to-end tests, so every e2e run tests what people start.
- `pnpm dev` keeps `tsx watch`: it restarts on every change, where startup matters less.

## Consequences

- The runner starts in under a second, and runs as a single process (tsx ran it as a child), so
  stopping it stops everything.
- A stack trace points into `dist/main.js`; `--enable-source-maps` maps it back to the sources.
- Two copies of `@noble/*` can be loaded (viem's, bundled, and the keystore's, external). They
  share no objects, so this is only a little memory.
- Upgrading viem changes the bundle; the e2e tests run the bundle, and the integration tests run
  the sources, so both are covered.
