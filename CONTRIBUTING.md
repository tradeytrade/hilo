# Contributing to Hilo

Thank you for helping. Bug reports, ideas, docs and code are all welcome.

- **A bug or an idea:** open an [issue](https://github.com/tradeytrade/hilo/issues/new/choose).
- **A security problem:** report it [privately](SECURITY.md).
- **A larger change:** open an issue first, so we can agree on it before you spend time on it.

Never paste a recovery phrase, private key, API key or RPC URL with a key into an issue, a pull request, a
screenshot or a commit.

## Set up

You need Node 26, pnpm 12 and, for the integration and end-to-end tests,
[Foundry](docs/SETUP.md#foundry).

```sh
pnpm install
pnpm dev        # editor on http://127.0.0.1:5173, runner on 127.0.0.1:4317
```

Read [Architecture](docs/ARCHITECTURE.md) first. [CLAUDE.md](CLAUDE.md) lists every command, the
conventions and the known traps; it is written for AI assistants but is just as useful to people.

## Before you open a pull request

| Command                 | What it runs                                   |
| ----------------------- | ---------------------------------------------- |
| `pnpm check`            | Lint, format, types, unit tests and build      |
| `pnpm test:e2e`         | The editor in a real browser (Playwright)      |
| `pnpm test:integration` | Real local chains. Slower: about seven minutes |

- **Every commit must pass `pnpm check`**, not only the last one. A hook checks each commit, and CI tests
  them one by one.
- Commit messages follow [Conventional Commits](https://www.conventionalcommits.org): `feat:`, `fix:`,
  `docs:`, `test:`, `chore:`.
- Add a test for what you change. A bug fix comes with a test that fails without it.
- Update the docs and the [changelog](CHANGELOG.md) if someone using Hilo would notice the change.
- Decisions that are hard to undo get a [decision record](docs/adr/README.md).

CI on a pull request from a fork has no access to this repository's secrets. Tests that need them use public
RPCs or are skipped, and a maintainer has to approve the run.

## Rules that are not negotiable

- **Nothing runs against mainnet**: forks and testnets only.
- Keys and recovery phrases are never logged or sent anywhere.
- Every on-chain write goes through the runner's pipeline (`apps/runner/src/tx/`).
- Contract addresses come from official docs, with the source next to them.
- Limits, confirmations and other protections are not weakened.

By contributing you agree that your work is published under the [MIT license](LICENSE), and to follow the
[code of conduct](CODE_OF_CONDUCT.md).
