# 0023. Token creation, launchpads, lists, batches and bundles

- Status: Accepted (2026-12-19), with all four recommendations; spike results below
- Date: 2026-12-19

## Context

Phase B of M7 adds four things on top of the Solana foundation (ADR-0022): creating tokens (native
and on launchpads), trading a token wherever it currently trades, working on lists of tokens and
wallets, and sending several transactions as one. The principle is unchanged: composable primitives
that users combine. Mainnet stays disabled for both families.

"Measured" below means a throwaway script run on 2026-12-19 against a
local Surfpool 1.10.0 fork, outside the repository. Nothing was sent to a public network.

### What was measured

| Question                                                  | Result                                                                                                     |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Does pump.fun's current program run on our fork?          | Yes: `create_v2`, `buy_exact_quote_in_v3`, `sell_v3` and `migrate_v2` all landed                           |
| Do creation and the creator's buy fit in one transaction? | Yes, but only just: **1,200 of 1,232 bytes**, with a 16-character name, 5-character symbol and 64-byte URI |
| Can an ordinary wallet graduate a token?                  | Yes. A 100 SOL buy completed the curve at about 85 SOL, and `migrate_v2` created the PumpSwap pool         |
| What happens to a buy between completion and migration?   | It fails with `BondingCurveComplete` (6005)                                                                |
| Is Surfpool's `sendBundle` all-or-nothing?                | Yes. Two wallets landed together; with a failing second transaction, no balance or curve changed           |
| Does Jupiter route tokens that are still on a curve?      | On mainnet state, yes for a pump.fun and a LaunchLab token; another LaunchLab token had no route           |
| Does Jupiter know a token created on our fork?            | No: `TOKEN_NOT_TRADABLE`. Its API only sees mainnet                                                        |

The last row shapes §4: without our own routes, a token created in Hilo could never be traded in
Hilo, because Hilo only writes to the fork and devnet.

## Decision

### 1. Create Token: one node, one provider interface

**Create Token** has a provider setting (Native, pump.fun, Meteora DBC) and its pins follow the
provider. Behind it, in the runner:

```ts
interface TokenProvider {
  readonly id: "native" | "pumpfun" | "meteora-dbc";
  readonly networks: readonly SolanaChainKey[];
  createToken(request): Promise<PlannedWrite>; // instructions, declared spends, rent, dialog lines
  buy(request): Promise<PlannedWrite>;
  sell(request): Promise<PlannedWrite>;
  status(mint): Promise<TokenStatus>; // none | curve (progress) | graduating | graduated (pool)
}
```

Providers only **plan**: they return instructions, and `SolanaPipeline` remains the one path that
simulates, confirms, signs and sends. The native provider has no market, so `buy` and `sell` refuse
and its status is `none`. A new **Token Status** node exposes `status` to scripts (on a curve or
not, progress, launchpad).

#### Native provider

| Standard                 | Metadata                                          | Why                                                                                                               |
| ------------------------ | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Token-2022** (default) | The metadata extension, stored in the mint itself | One account and one program; `@solana-program/token-2022`, already installed, builds it; Phase A already reads it |
| **SPL Token** (classic)  | Metaplex Token Metadata                           | Classic mints have no extensions, so Metaplex is the only way wallets and explorers can show a name               |

- Inputs: name, symbol, decimals, initial supply, image, description; options to revoke the mint,
  freeze and metadata-update authorities at creation. Without a freeze authority option the mint is
  created with none.
- Everything happens in **one transaction** (mint account, metadata, supply, revocations), so a
  half-configured token cannot exist.
- **Mint To** and **Revoke Authority** (mint, freeze or metadata update) are separate nodes. Both
  read the mint first and explain a problem before anything is signed: "This token's mint authority
  was already revoked, so its supply is final."
- Metaplex's Kit client (`mpl-token-metadata-kit` 0.0.3) depends on Kit 6; we are on 8.6. We encode
  the single instruction we need ourselves and test it against the deployed program.

### 2. Launchpads: pump.fun first, Meteora DBC second

|                            | **pump.fun** (first)        | **Meteora DBC** (second)                         | Raydium LaunchLab (not now)                                         |
| -------------------------- | --------------------------- | ------------------------------------------------ | ------------------------------------------------------------------- |
| Share of new tokens \*     | 78 %                        | about 10 %                                       | about 4 % (mostly Bonk.fun until August)                            |
| Program deployed (checked) | Mainnet and devnet, same ID | Mainnet and devnet, same ID                      | Two different IDs                                                   |
| Creator buy with creation  | Yes, measured               | The program has a first-swap path                | Raydium's demo sends two transactions                               |
| Who can graduate a token   | **Anyone**, measured        | **Anyone**: the payer is the only wallet signing | Only a wallet Raydium holds, so graduation can't be tested honestly |
| Published interface        | Docs and IDL; MIT SDK       | MIT SDK with the IDL                             | GPL-3.0 SDK, which we could not bundle                              |

\* Tokens created from 1 November 2025 to 7 October 2026, measured by Bitquery. Other sources
disagree on later months, and shares swing quickly. LaunchLab's docs
also give integrators until 21 December to upgrade their SDK.

The two also differ enough to prove the interface: pump.fun has one fixed curve, while DBC takes its
curve from a configuration account.

- **pump.fun:** 6 decimals, 1 billion supply and no mint or freeze authority, all set by the
  program. SOL pairs only for now. Mayhem mode and holder rewards stay off.
- **Meteora DBC:** paste an existing configuration address, or let Hilo create a simple one
  (SOL pair, 1 billion supply, 1 % fee, liquidity locked permanently, adjustable graduation
  threshold) as its own confirmed transaction. It is saved and reused. Token-2022, migrating to
  DAMM v2.
- **Creator buy** (optional, both): one amount, in the same transaction as the creation, with its
  own line in the dialog.
- **Size limit:** creation plus the creator buy leaves about 117 bytes for name, symbol and URI
  together. The block reports how many bytes to remove. A lookup table would lift this but costs an
  extra transaction and a deposit, so it waits until someone needs it.

**Program clients.** The official SDKs need web3.js 1.x and Anchor, which ADR-0022 ruled out. We
encode the few instructions we use with Kit, and test every discriminator, account order and
argument against the IDL from the MIT packages, kept as a fixture with its version. Codama could
generate full clients; it is a new toolchain for about eight instructions, so not yet.

**Interfaces change often** (pump.fun changed trades, fee recipients and fees between October and
November). So fee recipients, fees and curve parameters are **read from the program's own account**
each time, never hardcoded. Program IDs follow ADR-0020: recorded with their source and checked on
startup. Every transaction is simulated before signing, so a breaking change shows as a clear
failure, not a loss.

| Program                 | Address                                       | Source                                    | Seen on chain (2026-12-19) |
| ----------------------- | --------------------------------------------- | ----------------------------------------- | -------------------------- |
| pump.fun                | `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P` | pump-public-docs, `PUMP_PROGRAM_README`   | Mainnet, devnet            |
| PumpSwap                | `pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA` | pump-public-docs, `PUMP_SWAP_README`      | Mainnet, devnet            |
| Meteora DBC             | `dbcij3LWUppWqq96dh6gJWwBifmcGfLSB5D4DuSMaqN` | Meteora docs and SDK IDL                  | Mainnet, devnet            |
| Meteora DAMM v2         | `cpamdpZCGKUy5JxQXB4dcpGPiikHawvSWAd6mEn1sGG` | DBC SDK IDL (`migration_damm_v2`)         | Mainnet, devnet            |
| Metaplex Token Metadata | `metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s` | DBC SDK IDL; Metaplex docs to be recorded | Mainnet, devnet            |

pump.fun's devnet copy is older than mainnet's (its global account is 16 bytes shorter). The fork is
the main test network. Devnet is enabled per provider only after its instructions are checked there.

### 3. Signing for a new account

A mint (and a DBC configuration) must sign its own creation, but today the keystore refuses any
transaction with a second signer. The change is narrow:

- The keystore generates the account's key, keeps it in memory for that step only, and wipes it. It
  is never stored, logged or returned.
- It adds that signature only when the transaction **creates** that exact account, and only together
  with the wallet's own authorized signature. Any other second signer is still refused.
- The confirmation covers the new address, because it is part of the approved message.
- **After a crash**, the signed bytes in the journal are sent again, as today. If they expired
  without landing, running again creates a token with a new address; the old one can never land.

### 4. Buy and Sell find where the token trades

Buy Token and Sell Token keep their pins. Before planning a Solana trade, the runner reads the
token's status:

| Status                                      | Route                                                                   |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| On a curve, traded against the curve's coin | The launchpad, directly                                                 |
| On a curve, traded against another token    | Jupiter                                                                 |
| Graduating (complete, not migrated)         | Refused: "This token is moving to its exchange. Try again in a minute." |
| Graduated                                   | Jupiter                                                                 |
| Graduated, but unknown to Jupiter           | pump.fun tokens: PumpSwap directly. DBC tokens: a clear refusal         |
| Not from a known launchpad                  | Jupiter, as today                                                       |

- The dialog shows it: **Route: pump.fun bonding curve (62 % to graduation)**, or **Route: Jupiter
  (PumpSwap)**. Run history records it too.
- If a token graduates while the dialog is open, the simulation just before signing fails and
  nothing is sent.
- **PumpSwap directly is an addition to the spec.** Tokens graduated on the fork or devnet are
  unknown to Jupiter, so otherwise they could be bought but never sold.
- A pump.fun curve is found from the mint alone. A DBC pool also depends on its configuration, so
  Hilo recognizes the DBC tokens it created or that are in its records; the rest go to Jupiter.
- pump.fun's old cashback coins need an older instruction, so they go to Jupiter too.
- Get Token Price uses the same status, so it works for tokens on a curve.

### 5. Metadata and images

- **Local and fork:** the image and JSON go to the runner's data folder, named by their hash. The
  token's URI is the runner's loopback address. **Nothing leaves the machine**, and the URI only
  opens on it; the block says so.
- **Any network:** paste a URI you already host.
- **No upload service.** An opt-in upload to Irys devnet was approved only if it proved free. Its
  current docs say devnet uploads are paid with faucet tokens and document no free path, so it was
  dropped (spike, below).

### 6. List pins

- A list is a pin type of its own, written `list<wallet>`, `list<token>`, `list<amount>`,
  `list<address>`, `list<number>` or `list<string>`. Types stay plain strings, so saved scripts,
  wires and the editor keep working. Old scripts need no migration.
- A list holds one item type and one chain family, at most 1,000 items, and no nested lists.
  Validation, the JSON form and the connection rules share one definition.
- `list<wallet>` and `list<token>` convert to `list<address>`, like their single forms. A single
  value never becomes a list silently: **Make List** does it.
- A list pin is drawn as a grid icon in its item type's color.
- Sources: **Wallet List**, **Token List**, **Make List** and **Token Holdings**.

### 7. For Each, sequential or parallel

**For Each** takes a list of any item type and gives Item, Index and, at the end, how many
succeeded and failed. For Each Wallet stays as a shortcut on the same engine code.

- **Sequential** (default) or **parallel** with 2 to 10 at once.
- **When an item fails:** stop (default) or continue. A failed item is journaled as failed, so a
  resume does not quietly retry it. Two cases always stop the loop: the kill switch, and a
  transaction whose outcome is still unknown.
- **Each parallel item sees only its own values.** The engine keeps one set of block outputs per run
  today; a parallel iteration gets its own layer over it. After the loop, blocks inside it cannot be
  read, and validation says so.
- **Set Variable inside a parallel body is a validation error**: the result would depend on which
  item finished first, and a resume could differ from the first run.
- A Stop inside a parallel body starts no more items and lets the running ones finish.
- Two transactions from one wallet still go one after another (the existing per-wallet queue).
  Parallel helps across wallets. Dialogs appear one at a time.
- Step keys already include the iteration, so resume works unchanged. The editor shows progress on
  the loop ("3 of 10, 1 failed") and groups console lines by item.

### 8. Token Holdings and Sell Batch

**Token Holdings** lists a Solana wallet's tokens, from both token programs, as `list<token>` and
matching `list<amount>`. Filters: exclude or include only certain tokens, a minimum value in SOL
(off by default, since it needs a price per token), and hide NFTs and frozen accounts (on). EVM has
no way to ask a node for every token, so there the block explains that and points to Token List.

**Sell Batch** takes a wallet and either tokens plus a percentage of each, or exact amounts.

- Each sale is **its own transaction**, so one failure cannot undo the others. By default the rest
  continue; a setting stops at the first failure.
- **One dialog for the whole batch on Solana.** It lists every sale with its route, the minimum
  received and the totals, and approves exactly those messages. Dozens of dialogs would make the
  block useless. On EVM each sale keeps its own dialog for now.
- Each sale is simulated again just before signing. If its price moved past the slippage, that item
  fails with the reason instead of selling for less than you approved.
- Results: total received, how many succeeded and failed, the failed tokens as a list (so you can
  wire them into another try), and a table in the console and history.

### 9. Bundle

**Bundle** is a container, like a loop that runs once. The blocks hanging from its **Transactions**
output are collected instead of sent, so Transfer, Buy Token, Sell Token, Create Token and For Each
work inside it unchanged, from any of your wallets.

1. **Collect.** The body runs once and each write adds its transaction to the bundle.
2. **Check.** 1 to 5 transactions (Jito's limit), one network. The tip goes into the last
   transaction, as Jito recommends, so a failed transaction never pays it. The whole bundle is
   simulated in order with `simulateBundle`.
3. **Confirm once.** One dialog shows every transaction: wallet, action, amounts, fees, then the tip
   and totals per wallet. Each wallet's spending limits apply.
4. **Sign and send together**, after journaling all of them.
5. **Land or not.** If it lands, the body replays with the real results, using the path a resumed
   run already uses, and **Completed** runs. If not, **Failed** runs.

**When it does not land.** The same signed bytes are sent again until their blockhash expires.
Only then can they be signed again, for up to a configurable number of tries (default 2, maximum 5),
with the same messages and tip you approved. Console and history show: sent, waiting, landed in
block N, not landed (attempt 1 of 2), failed.

**Limits of a bundle:**

- Blocks inside cannot use the results of other writes inside (a received amount, for example),
  because they do not exist until it lands. Validation says so. A new token's address is known
  beforehand and can be used.
- Trades are quoted against the chain as it is now, so a bundle **cannot buy a token it also
  creates**. The creator buy covers that case.
- On Solana mainnet, Jito warns that after a fork in the chain, transactions of a bundle can be
  rebroadcast one by one. Hilo checks every signature, so a partial landing is reported as such and
  never retried.

**Networks.** Jito has no devnet service (its docs list mainnet and testnet), so Bundle works only
on the local fork, through Surfpool's version of the same API. That proves atomicity, ordering and
our handling of failures. It **cannot** prove tip levels, auctions or real landing rates. Surfpool's
status answer also differs slightly from Jito's (it reported slot 0), so landing is confirmed from
the transactions themselves. On devnet the block is refused with an explanation.

### 10. Schedules

Schedule grants accept only transactions they understand (ADR-0019). In this phase they learn the
new launchpad and PumpSwap trades, so Buy, Sell and Sell Batch can run unattended within their
budgets. Create Token, Mint To, Revoke Authority and Bundle need you present. No new permission
layers are added.

### 11. Templates

- **Create and Launch:** Create Token (native) with its metadata and supply, then Revoke Authority
  for mint and freeze, then Token Status and a notification. Runs on the fork and devnet.
- **Sell All Holdings:** Token Holdings (excluding SOL and USDC), then Sell Batch at 100 %, then a
  notification with the summary.

### 12. Out of scope

- Features whose purpose is to hide links between wallets or make activity look organic: hiding
  where funds came from, random amounts or timing that imitate independent buyers, wallet "aging".
- Any template that combines a launch, multi-wallet bundle buys and selling.
- The generic primitives above remain fully composable; scripts are not inspected for these uses.
- Also not in this phase: mainnet, Raydium LaunchLab, curves paired with anything but SOL, EVM token
  creation, and claiming creator fees.

## As built (2026-12-19)

What changed while building it, and why:

- **Launchpad trades are quoted by simulating them**, not with a copy of each program's formula. The
  quote then always includes whatever fees the program charges that day.
- **A bundle refuses the result of any write inside it**, a new token's address included. One rule is
  easier to explain, and using the address inside the bundle was of little use: a bundle cannot buy
  a token it creates.
- **Each transaction of a bundle must also work on its own** against the chain as it is now, because
  its fee and its changes are measured that way. So one wallet cannot spend inside a bundle what
  another transaction of the same bundle sends it.
- **A bundle that creates an account is tried once.** The new account's key signs once (§3), so it
  cannot sign a second try.
- **Inside a bundle a loop goes one by one and stops at the first failure**, whatever its settings
  say: a bundle has one order and is all or nothing.
- **Bundle always asks for an approval**, so a schedule cannot send one (§10).
- **A Meteora configuration is created outside bundles**, as its own transaction. Inside one, paste an
  existing configuration or create a token once before.
- **Create and Launch has no Token Status:** a token without a launchpad has nothing to report.
- **Sell Batch has a Summary output**, so a notification can say what was sold.

## Consequences

- One key-handling change (§3). CLAUDE.md asks for an independent review only for key handling or
  mainnet, so a short review limited to that step is proposed.
- The engine gains scoped outputs and recorded item failures. This is the riskiest change for
  existing scripts, so it lands early with the current tests untouched.
- One approval can now cover several transactions. Each signature is still tied to one exact,
  approved message, used once.
- Launchpad tests need mainnet state, so CI needs the `SOLANA_MAINNET_RPC_URL` secret. Without it
  they skip, and say so.
- Two launchpad interfaces will need upkeep. The IDL fixtures and the fork tests show when they
  change.

## Spike results (2026-12-19)

Throwaway scripts on a local fork, like the measurements above.

1. **DBC works end to end.** Creation plus the creator buy is **979 bytes**, so it has room to spare.
   Buys, sells, completion and migration to DAMM v2 all landed, the migration signed by an ordinary
   wallet. A configuration account costs about 0.006 SOL of rent.
   - A buy larger than what the curve has left fails (`InsufficientLiquidity`) unless it uses the
     partial-fill mode, so Hilo uses that mode and the minimum received still protects the buyer.
   - The pool's `migration_progress` reads 1 or 2 once complete, and 3 after migrating.
2. **Irys is skipped:** no documented free path (§5).
3. **Nobody graduates tokens on a fork.** On mainnet, keepers do it. Without them a complete curve
   can be neither bought nor sold. Since any wallet may do it, a small **Graduate Token** node is
   added for both launchpads.
4. **Quotes come from simulation.** A launchpad trade is simulated with the real wallet, and the
   balance change is the quote, fees included. The minimum received is that less the slippage. This
   replaces three copies of fee rules that change often, and Hilo simulates before signing anyway.
5. **Still to check with the real code:** PumpSwap trades on a token graduated on the fork, and
   pump.fun's older devnet copy (by simulation, before enabling devnet for it).

## Sources

Read on 2026-12-19:

- pump.fun: [public docs](https://github.com/pump-fun/pump-public-docs) at `e244b35ba7`,
  [`@pump-fun/pump-sdk`](https://www.npmjs.com/package/@pump-fun/pump-sdk) 4.3.1
- Meteora: [DBC docs](https://docs.meteora.ag/developer-guides/dbc.md),
  [SDK](https://github.com/MeteoraAg/dynamic-bonding-curve-sdk) 2.0.1 (MIT),
  [program source](https://github.com/MeteoraAg/dynamic-bonding-curve) (non-commercial licence: read
  for facts, nothing copied)
- Raydium: [LaunchLab docs](https://docs.raydium.io/products/launchlab.md),
  [program addresses](https://docs.raydium.io/reference/program-addresses.md)
- Jito: [low latency transaction send](https://docs.jito.wtf/lowlatencytxnsend/)
- Surfpool: [`rpc/jito.rs`](https://github.com/solana-foundation/surfpool/blob/v1.10.0/crates/core/src/rpc/jito.rs)
  at v1.10.0
- Irys: [networks](https://docs.irys.xyz/build/d/networks),
  [bundlers](https://docs.irys.xyz/onchain-storage/bundlers)
- Market share: [Bitquery](https://bitquery.io/investigations/solana-launchpad-year)
  (checked 10 October 2026)
