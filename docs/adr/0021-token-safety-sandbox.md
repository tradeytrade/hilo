# 0021. Token Safety Check: a round trip on a throwaway fork

- Status: Accepted
- Date: 2026-12-06

## Context

The Token Safety Check (M6) must tell whether a token can be sold before a script buys it. The
honeypot, which lets you buy but never sell, is the case that loses everything, and it can only
be seen by trying to sell. Reading the contract is not enough: a honeypot's check can sit anywhere
in its transfer logic, and a fee-on-transfer token looks ordinary until it moves.

Options:

1. **Static reads only** (bytecode patterns, `owner()`): cheap, but it misses the honeypot itself.
2. **A third-party honeypot API**: sends what the user trades to an outside service, needs an API
   key, and does not cover the local fork or testnets.
3. **`eth_simulateV1` on the network's RPC**: runs a buy and a sell with state carried between
   them, but not every RPC supports it, and the public Base Sepolia endpoint is not guaranteed to.
4. **A real round trip on a throwaway local fork**: start `anvil --fork-url <network RPC>`, buy,
   transfer, sell, measure, stop it.

## Decision

Option 4, plus the static reads of option 1 for the score.

- `TokenSafety` (runner, `apps/runner/src/safety/`) starts one anvil per check, on a free
  127.0.0.1 port, forking the network the run uses (the local fork, or the testnet). Checks run one
  at a time. The fork is always stopped, also on failure, timeout (120 s) and when the run stops.
- The trader is a **random address the fork impersonates**. No key is created or used, and the
  keystore is never touched. The viem client in `token-sandbox.ts` is built only from the sandbox's
  own URL, so nothing it sends can reach the real network.
- It measures: the buy tax (quoted vs received), a transfer tax (a plain transfer of a tenth),
  the sell (quoted vs received), the pool's native-coin liquidity, an owner that has not renounced,
  owner powers found by selector in the code (of the implementation, for a proxy: ERC-1967 and the
  older ZeppelinOS slot), and upgradeability.
- `scoreToken` turns that into 0–100 and plain reasons. Unsellable is always 100. A token that takes
  a fee on transfer cannot be sold through Uniswap V3 at all (pools refuse it), so it is reported
  as unsellable, with that explanation.
- **A check that cannot finish is an error, never a pass.** The node then fails and the run stops;
  it does not continue through Yes.
- Errors never quote the network's RPC URL (it may hold an API key).

### The write-paths exception

`write-paths.test.ts` allows `sendTransaction` in exactly one runner file besides the test harness:
`apps/runner/src/safety/token-sandbox.ts`, with the reason above. Its transactions are not on-chain
writes in the sense of SECURITY.md: they exist only on a private chain that is deleted seconds later.

## Consequences

- The runner needs Foundry's `anvil` for the check, as it already does for the local fork. Without
  it the check fails with an explanation.
- A check takes a few seconds (fork start, then RPC reads of the touched state from the network).
- The score is a heuristic: a low score is not a guarantee. Since the amendment below it is for
  information only and no longer decides Yes or No.

## Amendment (2026-12-17): blocking findings and warnings

Routing on one score mixed two different things. A token that cannot be sold loses the money; a
token whose issuer can pause, freeze or upgrade it (USDC, USDT) is centrally controlled but
tradable. The Safe Buy template, with a stricter score limit (30), refused USDC (score 50, all
of it from admin controls) every time.

The report now sorts its findings:

- **Blocking:** it cannot be bought, it cannot be sold (honeypot, or a fee on transfer that Uniswap
  V3 refuses), or its pool holds almost nothing (under 0.1 of the native coin). Taxes are reported
  as numbers and the block blocks one above its own limit (`maxTaxPct`, default 10 %).
- **Admin controls:** an owner that has not renounced, an upgradeable proxy, and owner powers found
  in the code (mint, pause, blacklist, fee setters, sale caps). Warnings by default, with an
  explanation; they block only when the block's **Treat admin controls as blocking** is ticked.
- **Warnings:** a thin pool (under 1 of the native coin), a tax within the limit.

The block goes through No only on blocking findings, and outputs `blocking` (boolean) and
`warnings` (one per line, for a Notify message) next to the taxes and the score. Its
`maxRiskScore` setting is gone; old scripts that still carry it load, and it is ignored.
