# 0015. Dependency policy: latest compatible, with recorded holdbacks

- Status: Accepted
- Date: 2026-12-02

## Context

The owner wants Node, pnpm, Foundry and every dependency on their latest versions. Some latest
versions are incompatible with the rest of the toolchain, and a version published minutes ago is a
supply-chain risk.

## Decision

- Node: latest LTS, pinned exactly in `.nvmrc`. pnpm: pinned exactly in `packageManager`.
  Foundry: latest release, pinned in `.github/workflows/integration.yml`.
- Dependencies: latest version. When the latest is incompatible, use the newest compatible one and
  record it below.
- Upgrade one group at a time. After each group run `pnpm check` and `pnpm test:integration`, then
  commit it as `chore(deps): …`.
- Keep pnpm's default release-age guard (versions younger than one day are not installed).

## Holdbacks (as of 2026-12-02)

| Package                       | Held at | Latest  | Reason                                                                                     |
| ----------------------------- | ------- | ------- | ------------------------------------------------------------------------------------------ |
| `typescript`                  | 6.0.3   | 7.0.2   | typescript-eslint 8.74.0 (latest; canary too) requires `<6.1.0`. See ADR-0003              |
| `vite`                        | 8.4.0   | 8.4.1   | Published less than 24 h before the upgrade. No incompatibility; taken in the next upgrade |
| `@vitejs/plugin-react`        | 6.3.0   | 6.3.1   | Same                                                                                       |
| `lucide-react`                | 1.85.0  | 1.86.0  | Same                                                                                       |
| `@testing-library/user-event` | 14.6.13 | 14.6.14 | Same                                                                                       |

`@xyflow/react` is on 13 since Milestone 3 (ADR-0016).

## Consequences

- `pnpm -r outdated` should list only packages in the holdback table.
- Removing a holdback means deleting its row in the same commit that upgrades the package.
