# 0026. Solana requests and on-chain prices

- Status: Accepted (2026-12-21). The owner asked for each part; this records how it was built.
- Date: 2026-12-21

## Context

Testing M8 Part 1, the owner found Solana very slow and the Token Price block failing often. We
measured before changing anything (`pnpm measure:solana`):

- Raw latency was fine: 35–50 ms a request on every endpoint.
- Solana's public RPCs limit **each method** in a sliding window of about 10 seconds, and count
  refused requests too (their `x-ratelimit-method-*` headers, the same on devnet and mainnet):
  10 for `getTokenAccountsByOwner`, `getSignatureStatuses` and `getSignaturesForAddress`, 50 for
  `getAccountInfo` and `getMultipleAccounts`, 100 for `getLatestBlockhash`, 150 for most others.
  A 429 says `Retry-After: 10`. A free Helius plan refuses past 10 requests a second.
- The wallet panel sent three requests per Solana wallet on every refresh, plus two per token, with
  no batching and no cache, and refreshed after every transaction even when hidden. The second of
  two quick refreshes on public devnet got two 429s and lost a wallet's balances.
- Prices were full Jupiter swap builds. Jupiter allows 30 requests a minute without a key and 60
  with a free one, counted per IP across all its paths: about 25 back-to-back requests worked,
  then everything was refused for the rest of the minute. Hilo retried a 429 twice, at once.

## Decision

1. **A request queue per Solana endpoint** (`packages/chain/src/solana/rpc-queue.ts`), under Kit's
   own transport. It keeps requests in sliding windows: on a public endpoint each method gets a
   fifth less than its limit above per 11 seconds (a method not listed starts at 8, and a 429 that
   names its limit sets it), with 90 per 10 seconds overall; a provider URL gets 8 a second
   (`HILO_SOLANA_RPS` to change it); Surfpool is not limited. It shares one answer among identical
   reads in flight, and after a 429 waits for Retry-After (or a doubling backoff with jitter), up
   to 4 retries, holding back only that method on a public endpoint and the whole endpoint on a
   provider. Only methods that read (`get…`) are shared; a
   send, an airdrop or a simulation always goes on its own. The queue never sees or logs the URL.
2. **Batched reads.** The panel's SOL balances are one `getMultipleAccounts`; mints and their
   Metaplex metadata are one more, and are kept for a minute. The panel's answer is kept 4 seconds
   and shared while in flight, and forgotten after every Solana transaction.
3. **Prices on chain first** (`apps/runner/src/prices/solana-prices.ts`), in this order: a
   launchpad token's bonding curve, or its pool once graduated (Pump; a graduated Meteora DBC token
   has no pool reader yet); Pyth's sponsored price feeds for SOL, ETH, USDC and USDT, read through
   the same network's RPC; then Jupiter's Price API V3 for anything else, **on the fork only**,
   because its prices are mainnet's and a devnet token has none. Prices are exact (decimal text,
   never floats), kept 10 seconds and shared in flight. Each price says its source, and its age when
   it has one.
4. **A price that cannot be read now is retried, not fatal.** Limits and network failures are
   retryable (`RetryableError`), and the console says why: "Price of X unavailable for now: …
   Retrying in 1 s". A token nobody prices stops the block with a message saying what would work.
5. **Read only what is shown.** The editor reads balances only while a Wallets panel is open and the
   tab is visible; anything that changed meanwhile is read when it shows again.
6. **Say when an endpoint is public.** `/api/v1/chains` reports each Solana network's endpoint kind
   and the setting that changes it (for the fork: where Surfpool reads mainnet from), and whether
   `JUPITER_API_KEY` is set — never a URL or a key. The Wallets panel turns that into a note.

## Pyth details and sources

- Receiver program `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ` and push oracle
  `pythWSnswVUd12oZpeFP8e9CVaEqJg25g1Vtc2biRsT`, the same on mainnet and devnet (Pyth's
  documentation, "Solana price feed accounts"). A feed account is the push oracle's PDA of
  `[shard u16 LE, feed id]`, shard 0; feed IDs are Hermes's.
- Only fully verified updates of the feed asked for are used, after checking the account's owner
  and discriminator. On devnet an update older than 10 minutes (3 hours for stablecoins, which
  update rarely there) is not used; on the fork the age is shown instead, since Surfpool keeps its
  first copy.
- All four accounts were read on mainnet and devnet on 2026-12-21 and decoded as expected.
- Mints: USDT from tether.to's supported protocols; ETH is Wormhole's Portal ETH, from Wormhole's
  archived token list. BTC is not mapped: no official source for cbBTC's Solana mint could be read.

## Consequences

- The wallet panel's first refresh on public devnet goes from 3 requests per wallet to about 1 + 2
  per wallet, and repeats within 4 seconds cost nothing. Measured numbers are in the PR.
- Pricing SOL, USDC or a launchpad token costs no Jupiter request at all; other tokens on the fork
  cost one cheap price request instead of a swap build.
- On devnet, a token that is neither a launchpad token nor a Pyth asset has no price. That was
  already true in practice (Jupiter knows no devnet tokens); now the message says so.
- Arbitrary DEX tokens are not yet priced from their pools: that needs pool discovery per DEX. It
  can be added behind the same service.
