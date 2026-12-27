# 0020. Contract addresses: official sources, typed config, startup verification

- Status: Accepted
- Date: 2026-12-05

## Context

From M5 the runner swaps through Uniswap V3. A wrong router address is the most direct way to lose
funds: approvals and swaps would go to a contract we did not mean. Addresses written from memory, or
copied from a blog or a block explorer label, are exactly how that happens.

## Decision

1. **Only official deployment pages.** Every Uniswap address comes from Uniswap's own deployment
   documentation, and nowhere else:
   - Base and Base Sepolia:
     <https://developers.uniswap.org/contracts/v3/reference/deployments/base-deployments>. On
     2026-12-05 this page redirected to its Markdown form,
     <https://developers.uniswap.org/llms.mdx/docs/protocols/v3/deployments/v3-base-deployments>,
     which is what was read ("Contract" table and "Wrapped Native Token Addresses").
   - Ethereum Sepolia:
     <https://developers.uniswap.org/contracts/v3/reference/deployments/ethereum-deployments>
     (read as `.../llms.mdx/docs/protocols/v3/deployments/v3-ethereum-deployments`).
   - WETH on Base is the L2 predeploy `0x4200…0006`, also listed by Base:
     <https://docs.base.org/base-chain/network-information/base-contracts>.
   - USDC, used only by tests and examples, comes from Circle:
     <https://developers.circle.com/stablecoins/usdc-contract-addresses>.
2. **Typed config, one place.** The addresses live in `packages/chain/src/uniswap/deployments.ts`
   (`UNISWAP_V3`, keyed by chain), each table with its source URL. Each address passes through
   `getAddress`, so a typo in the checksum fails at load. The local fork (`anvil-base-fork`,
   chain 31337) uses the Base mainnet table, because it forks Base.
3. **Verified before use.** The first time the runner needs Uniswap on a network,
   `ChainClients.uniswap()` reads the bytecode at every address (factory, QuoterV2, SwapRouter02,
   NonfungiblePositionManager, WETH). If any is empty, Hilo refuses to swap on that network, names
   the missing contracts, and keeps refusing (the result is cached; only an RPC failure is retried).
   This also catches pointing the fork at the wrong upstream chain.
4. **Cross-check when recording.** When the values were recorded, `eth_getCode` on Base Sepolia and
   Ethereum Sepolia returned code for all of them, and the sizes matched between the two testnets
   (factory 24,535 bytes, QuoterV2 8,273, SwapRouter02 24,497, NonfungiblePositionManager 24,384),
   as expected for the same compiled contracts. The Base table is checked by the fork integration
   test (`uniswap.int.test.ts`), which swaps against the real ETH/USDC pool.

## Consequences

- Adding a network means adding its table from its official page, with the URL, in one commit; the
  startup check then guards the deployment itself.
- An address can still be wrong in a way that has code (a different contract). The source discipline
  is the defense against that; the bytecode check only catches empty addresses and wrong chains.
- Test-only contracts (the taxed and honeypot tokens) are compiled from `contracts/src` and deployed by
  the tests themselves on local anvil chains; they never get an entry here.
