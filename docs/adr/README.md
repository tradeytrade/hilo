# Architecture Decision Records

Short records of decisions that are hard to reverse or easy to forget. Format: MADR-lite
(Context → Decision → Consequences). A superseded ADR is kept and marked, never deleted.

| #                                               | Decision                                                     | Status             |
| ----------------------------------------------- | ------------------------------------------------------------ | ------------------ |
| [0001](0001-record-decisions.md)                | Record architecture decisions                                | Accepted           |
| [0002](0002-monorepo-internal-packages.md)      | pnpm + Turborepo, internal TS-source packages                | Accepted           |
| [0003](0003-typescript-6.md)                    | TypeScript 6.0.x, not 7.x                                    | Accepted           |
| [0004](0004-blueprint-execution-model.md)       | Blueprint execution model                                    | Accepted           |
| [0005](0005-capability-injection.md)            | Capability-injected nodes; simulation via the same run       | Accepted           |
| [0006](0006-amounts-are-bigint.md)              | Amounts are bigint + decimals + token                        | Accepted           |
| [0007](0007-runner-key-custody-auth.md)         | Runner-only key custody and local auth                       | Amended by 0017    |
| [0008](0008-keystore.md)                        | Keystore format and location                                 | Amended by 0017    |
| [0009](0009-idempotent-runs.md)                 | Idempotent runs via step keys and a write-ahead journal      | Accepted           |
| [0010](0010-fork-chain-id.md)                   | Anvil fork uses a non-production chain ID                    | Accepted           |
| [0011](0011-react-flow-12.md)                   | React Flow 12.x, not 13.x                                    | Superseded by 0016 |
| [0012](0012-zod-shared-schemas.md)              | zod 4 schemas shared by runner and editor                    | Accepted           |
| [0013](0013-stuck-transactions.md)              | Stuck transactions: Speed up and Cancel                      | Accepted           |
| [0014](0014-inline-literals.md)                 | Inline literal values on data inputs                         | Accepted           |
| [0015](0015-dependency-policy.md)               | Dependency policy: latest compatible, recorded holdbacks     | Accepted           |
| [0016](0016-react-flow-13.md)                   | React Flow 13                                                | Accepted           |
| [0017](0017-keystore-and-token-as-built.md)     | Keystore and runner token, as built                          | Amended by 0018    |
| [0018](0018-bootstrap-code-and-tab-sessions.md) | One-time startup link and per-tab sessions                   | Accepted           |
| [0019](0019-signing-authority.md)               | Who may sign: confirmations, step-up, schedule grants        | Accepted           |
| [0020](0020-contract-addresses.md)              | Contract addresses: official sources, verified on startup    | Accepted           |
| [0021](0021-token-safety-sandbox.md)            | Token Safety Check: a round trip on a throwaway fork         | Accepted           |
| [0022](0022-solana-chain-family.md)             | Solana as a second chain family                              | Accepted           |
| [0023](0023-token-launch-and-batches.md)        | Token creation, launchpads, lists, batches and bundles       | Accepted           |
| [0024](0024-more-evm-networks.md)               | Arbitrum, Optimism, Polygon and BNB Chain                    | Accepted           |
| [0025](0025-removing-wallets.md)                | Removing empty wallets (archive, restore, read-only mainnet) | Accepted           |
| [0026](0026-solana-speed-and-prices.md)         | Solana request queue, batched reads and on-chain prices      | Accepted           |
| [0027](0027-bundled-runner.md)                  | Run the bundled runner (startup in under a second)           | Accepted           |
| [0028](0028-mainnet-and-auto-signing.md)        | Mainnet, a separate mainnet vault, auto-signing policies     | Accepted           |
