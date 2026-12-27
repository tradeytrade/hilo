# 0010. Anvil fork uses a non-production chain ID

- Status: Accepted
- Date: 2026-11-30

## Context

By default an Anvil fork of Base reports chain ID 8453. Any transaction signed on the fork (EIP-155
includes the chain ID) would also be a valid transaction on real Base mainnet. The HD wallets have
the same addresses on every chain. If raw signed bytes ever leaked from a log, a test fixture or a
misconfigured RPC URL, they could be replayed for real.

## Decision

- The fork runs with `--chain-id 31337` (`HILO_FORK_CHAIN_ID`).
- `assertSafeForkChainId()` in `@hilo/chain` rejects any chain ID that viem lists as a production
  network, so a misconfiguration fails fast.

## Consequences and caveats

- Contracts that read `block.chainid` may behave differently on the fork than on Base:
  - **EIP-712 domain separators** (EIP-2612 permits, typed orders) are computed with 31337.
    Signatures made on the fork are invalid on Base, which is the point. But a contract that
    caches its domain separator at deployment (chain ID 8453) and compares the cached chain ID with
    `block.chainid` will rebuild the separator, reject signatures, or revert.
  - **Permit2** is affected the same way. Bridges and oracles that check the chain ID may refuse
    to operate.
- Hilo v1 uses classic exact-amount `approve()` + Uniswap V3 SwapRouter02, and neither depends on
  the chain ID. **An integration test (Milestone 5) performs a full Uniswap V3 swap** (quote →
  approve → swap → balance check) on a Base fork running with chain ID 31337, so a regression shows
  up immediately.
- Any future feature that uses signatures (Permit2, EIP-2612 permits, aggregator orders) must add
  its own fork test at chain ID 31337, or document why it is fork-incompatible.
- The fork has no public explorer, so explorer links are disabled in fork mode.
