# 0028. Mainnet, a separate mainnet vault, and auto-signing policies

- Status: **Accepted** (approved by the owner on 2026-12-22, amended on 2026-12-27 and 2026-12-28; Part C built on 2026-12-28)
- Date: 2026-12-22
- Amends: 0007, 0017, 0019 (grants become one kind of policy and may last 30 days), 0022 §7, 0023 §10, 0025
- Covers: Track 2, Parts B and C (`docs/PLAN.md`)

## Amendment (the owner, 2026-12-28)

After a first real transfer on Base mainnet, mainnet becomes a normal mode. This section wins over everything below, the 2026-12-27 amendment included:

1. **There is no mainnet switch and no first-time notice.** Mainnet is always available, and each network is as soon as its `<NETWORK>_RPC_URL` is in `.env`. Without it, Hilo says which setting to add and nothing else. A public RPC still can't send (B2).
2. **No warnings that only restate the obvious:** the red band of B3, "real money", "experimental" and "check every line" are gone. What is information stays: the network's name, mainnet's red, the browser tab's title, one dialog with amount, recipient and fee, and real errors (a failed simulation, a token that can't be sold).
3. **A first-time user starts in Simulation.** After that, Hilo opens in the mode used last in that browser.
4. **Locking doesn't depend on a switch:** a Lock button in the top bar while the mainnet vault is open, and the 5-minute auto-lock.
5. **Part C follows the same approach:** caps are suggested and can be removed, and no text is there only to warn.

## Part C as built (2026-12-28)

What differs from the text of Part C below, and why:

1. **"Auto-approve everything" does not take a call that can't be decoded** (C1 said it would). Everything Hilo builds today can be decoded, so this only happens when the bytes do not do what the transaction says. Then the usual dialog asks.
2. **SOL's price comes from Pyth on chain and from Jupiter,** the higher of the two, instead of a Chainlink feed. Hilo already read both.
3. **Every cap can be left empty.** A rule without all of its amounts is not narrow, so it lasts 7 days at most. Without the dollar cap, "Auto-approve everything" also signs tokens whose price is unknown; if a cap is set later, those count as 0.
4. **The top-bar indicator is short under 1900 px:** "AUTO-SIGNING" in red, or "Auto-signing" in amber. The number of rules and the time left are in its tooltip and its accessible name.
5. **Grants and policies share one engine** (`apps/runner/src/policies/`). A schedule's grant is a policy of kind `schedule`, with its own fields and checks (`apps/runner/src/schedules/`). It is checked first, then the rules. A grant goes when it expires and its schedule stays; a rule stays listed as expired.
6. **A script chosen for a rule is pinned to its current version by default** (the owner, 2026-12-28); the form can turn that off. When a pinned script changes, the rule is not paused: it stops matching that script, and its card says so. Editing and saving the rule covers the new version.
7. **The token list also limits what a swap may buy** (the owner, 2026-12-28), unless "Any token" is ticked. Until then it only limited what may leave the wallet.
   - What is bought is read from the swap's bytes on EVM, and on Solana from the amount the pipeline requires to arrive. The approval before a swap is held to the same token.
   - A token can be listed as **only bought**: a rule may buy it and never send, sell or approve it. It needs no amounts, so the rule can still last 30 days. Choosing a script lists what it buys this way.
   - The network's coin is always listed, because it pays the fees, so selling for it needs nothing more.
   - Not counted as bought: a new token that a script itself creates (its action is token creation).
   - Rules saved before this are not changed. One with a token list now asks for swaps into a token it does not list, until it is edited. "Any token" rules, "Auto-approve everything" and schedules sign what they did.

### Price feeds

Checked on 2026-12-28 against the official pages, and each contract or account read on its mainnet.

**Chainlink:** [the address pages](https://docs.chain.link/data-feeds/price-feeds/addresses) (each network's Mainnet table), and the list those pages are built from (`https://reference-data-directory.vercel.app/feeds-<file>.json`). All answer with 8 decimals.

| Network  | Address                                      | Pair        | Updates at least every |
| -------- | -------------------------------------------- | ----------- | ---------------------- |
| Ethereum | `0x5f4eC3Df9cbd43714FE2740f5E3616155c5b8419` | ETH / USD   | 3600 s                 |
| Base     | `0x50015f8b17fb2C290Dde41fDc246ed0dcEE93a8b` | ETH / USD   | 1200 s                 |
| Arbitrum | `0x639Fe6ab55C921f74e7fac1ee960C0B6293ba612` | ETH / USD   | 1755 s                 |
| Optimism | `0x13e3Ee699D1909E989722E753853AE30b17e08c5` | ETH / USD   | 1200 s                 |
| Polygon  | `0xAB594600376Ec9fD91F8e885dADF0CE036862dE0` | MATIC / USD | 27 s                   |
| BNB      | `0x0567F2323251f0Aab15c8dFb1967E4e8A7D42aeE` | BNB / USD   | 27 s                   |

- Polygon's feed keeps the coin's old name; Chainlink's list gives POL as its base asset.
- Base used `0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70` before: a genuine Chainlink feed with the same price, but the page lists it as the Shared SVR proxy, made for lending protocols and [possibly a little later](https://docs.chain.link/data-feeds/svr-feeds). Hilo now uses the standard one.

**Pyth:** the [programs](https://docs.pyth.network/price-feeds/core/contract-addresses/solana), the [feed IDs](https://docs.pyth.network/pro/price-feed-ids) and the [sponsored accounts](https://docs.pyth.network/pro/sponsored-feeds). Each account belongs to the receiver program and holds its feed's ID, with 8 decimals.

| Pair       | Account                                        |
| ---------- | ---------------------------------------------- |
| SOL / USD  | `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE` |
| USDC / USD | `Dpw1EAVrSB1ibxiDQyTAW6Zip3J4Btk2x4SgApQCeFbX` |
| USDT / USD | `HT2PLQBcG5EiCcNSaMHAjSgd9F98ecpATbk4Sk5oYuM`  |
| ETH / USD  | `42amVS4KgzR9rA28tkVYqVXjq9Qa8dcZQMbH5EYFX6XC` |

The code refuses a feed with another pair or other decimals, and an old price.

## Amendment (the owner, 2026-12-27)

Hilo is an open-source tool and people are responsible for what they do with it, so friction is kept low.
Where the text below says otherwise, this section wins:

1. _(Dropped on 2026-12-28.)_ **Mainnet is turned on in Settings,** not with `HILO_ENABLE_MAINNET`, which is ignored now. A short notice shows the first time only. Turning it off locks the mainnet vault, and is refused while a mainnet run is going.
2. **One dialog per send, the same as on a testnet.** The typed network name, the typed "allow" for slippage and the typed phrase that created the vault are gone. The dialog still shows the slippage, and names the network in red.
3. **The mainnet vault is created with a limits preset,** which its password can change later:
   - _Careful_: the table in B4.
   - _Normal_: ten times Careful's limits, and one click is enough up to the limit per transaction. That is 0.1 ETH a transaction and 0.5 ETH in 24 hours (about $150 and $700), and the same scale for the other coins.
   - _No limits_: a click confirms any amount of any token, and nothing asks for the password. Limits set by hand afterwards still count.
   - Choosing a preset replaces the limits set for single coins and tokens on mainnet.
4. **What stays:** the red color and network names, the separate vault, simulation before signing, exact approvals, a provider RPC per network, and what B5 turns off.
5. **Auto-signing caps (Part C)** follow the same idea: suggested by default, and the user can remove them.
6. **Sending was unlocked before Part C,** after the whole send path ran on a local fork of every mainnet and a short independent review of that path ([report](../reviews/m8-mainnet-review.md), which also lists what forks cannot prove). Part C gets its own review.

## Context

Hilo has run on forks and testnets only. Mainnet is "off" in four separate places:

- the `HILO_ENABLE_MAINNET` flag;
- the vault's `kind` (`development` only);
- the network list (mainnets have no RPC entry for writing);
- the pipeline's first stage (it refuses any other network).

The only mainnet reads are balances, for removing a wallet (ADR-0025).

The owner now wants three things:

- real mainnet use, with its own seed and unmistakable UI;
- automation that signs without a dialog when a request matches a rule;
- schedule grants (ADR-0019) to keep working.

This ADR decides how. It changes what may sign for real money, so it is designed before any code, and a short independent review of these paths comes before the track is done.

Three invariants hold throughout:

1. **The development seed never signs on mainnet, and the mainnet seed never signs anywhere else.**
2. **Every write still goes through the one pipeline** (validate → simulate → limits → authorize → sign → journal → broadcast). Policies and grants only replace the _authorize_ step, never the others.
3. **Nothing signs without a dialog unless an active rule matches it exactly.** The default is to deny.

## Part B: mainnet

### B1. A separate mainnet vault

- **A second file, `keystore.main.json`.** It uses the same format as the development vault (ADR-0017): AES-256-GCM, scrypt, and `kind: "mainnet"` authenticated as additional data. A file renamed from one kind to the other fails to decrypt.
- **Its own 24 words, its own backup check, and its own password.** At creation the runner refuses a password that also opens the development vault, so one leaked password can't open both.
- **When it can be created:** at any time, from Wallets, with a limits preset.
- **Auto-lock:** 5 minutes, versus 15 for the development vault. A manual lock and a restart lock both vaults.
- **The kill switch** works as today, for both vaults: it stops every run, refuses every signature and pauses all auto-signing until a vault password resets it. It doesn't lock the vaults, because nothing can sign while it is on.
- **Wallets carry their vault.** The `wallets` table gets a `vault` column (`development` | `mainnet`), with indexes counted per vault and family.
  - The keystore signs a mainnet chain only with a mainnet-vault wallet, and any other chain only with a development wallet.
  - The pipeline checks the same at its first stage, so a mismatch is refused twice, by two independent pieces of code.
- **The development vault reset (Part A) must never touch the mainnet vault, its wallets or its records.** As merged, the reset deletes _every_ wallet, run, transaction and spend entry, which is right only while all of them are development ones. So step 1 of the plan narrows it to development records, with a test that a reset leaves a mainnet wallet and its history intact, before any mainnet wallet can exist.
- **Removing mainnet wallets** uses the existing rules (ADR-0025), which read every network first.
- **Restore from words** works as for the development vault, and the words must derive the saved mainnet wallets.

### B2. Networks and RPCs

- **Mainnets:** Ethereum, Base, Arbitrum, Optimism, Polygon, BNB Chain and Solana. All of them already exist in `chains.ts` and `networks.ts` and are read-only today.
- **Writing needs a provider RPC from `.env`.** The variables are `ETHEREUM_RPC_URL`, `BASE_RPC_URL`, `ARBITRUM_RPC_URL`, `OPTIMISM_RPC_URL`, `POLYGON_RPC_URL`, `BNB_RPC_URL` and `SOLANA_MAINNET_RPC_URL` (Helius).
  - These are the variables the forks already read from.
  - The public fallback stays for reads only. Public RPCs lag and limit, which is acceptable for a balance but not for a nonce or a broadcast.
  - A network without its variable shows "Mainnet needs BASE_RPC_URL in .env (see docs/SETUP.md)" and can't be chosen.
- **Each RPC proves its chain** before use: the chain ID, or the genesis hash on Solana, as today. Errors never quote a URL.
- **Contract addresses (routers, quoters and factories).**
  - The fork entries in `v3-dex/deployments.ts` already hold mainnet's addresses, since a fork copies mainnet, and their sources are recorded.
  - Base, Arbitrum, Optimism, Polygon and BNB Chain get mainnet entries that reuse those addresses.
  - Ethereum mainnet, which has no fork, gets its entry from its recorded source (`DEX_SOURCES.ethereum`), checked against the official page.
  - All of them are checked with `getCode` on startup.
- **Solana's blockhash rule changes on mainnet** (ADR-0022 §4).
  - Today the keystore refuses a real blockhash, so a fork transaction can't be replayed on mainnet.
  - On mainnet it requires a real one, fetched from the mainnet RPC that proved its genesis hash.
  - A development wallet still never signs one (B1).

### B3. Unmistakable UI

Mainnet must never be confused with a test network:

- _(Dropped on 2026-12-28.)_ **A persistent band across the top of the window:** "MAINNET · real money", in a new `--mainnet` red with its own contrast test in `tokens.test.ts`. It shows whenever the mode is Mainnet or the mainnet vault is unlocked.
- **The browser tab title** gets a "● MAINNET" prefix.
- **Every place that names a network names mainnet in red:**
  - the mode button and the network picker;
  - every console line (`[Base · MAINNET]`);
  - every confirmation dialog, under a red header bar with the network ("Base · MAINNET");
  - every History entry and every schedule card.
- **The Wallets tab keeps the two vaults apart:** "Development (forks and testnets)" and "Mainnet". Mainnet wallets are listed only under Mainnet, and block pickers in Mainnet mode offer only mainnet wallets. A script never mixes vaults; mixing is a validation error, like mixing families.

### B4. Conservative defaults

| Setting                | Development                                             | Mainnet (default)                                                                  |
| ---------------------- | ------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Spending limits        | 1 ETH per transaction, 5 ETH per 24 h (scaled per coin) | The preset: Careful (the table below), Normal or No limits                         |
| Tokens without a limit | Password                                                | Password, always (never with No limits)                                            |
| Password (step-up)     | Above a limit                                           | Every send above the password threshold (table below), and above any limit         |
| Simulation             | Required                                                | Required; also **repeated right before signing** (closes M5 review R11 on mainnet) |
| Slippage               | Script value                                            | Script value, shown in the dialog                                                  |
| Unlimited approvals    | Refused                                                 | Refused                                                                            |

#### Careful: the default mainnet limits per network

| Network   | Password above | Limit per transaction | Limit per 24 h |
| --------- | -------------- | --------------------- | -------------- |
| Ethereum  | 0.002 ETH      | 0.01 ETH              | 0.05 ETH       |
| Base      | 0.002 ETH      | 0.01 ETH              | 0.05 ETH       |
| Arbitrum  | 0.002 ETH      | 0.01 ETH              | 0.05 ETH       |
| Optimism  | 0.002 ETH      | 0.01 ETH              | 0.05 ETH       |
| Polygon   | 50 POL         | 250 POL               | 1,250 POL      |
| BNB Chain | 0.006 BNB      | 0.03 BNB              | 0.15 BNB       |
| Solana    | 0.05 SOL       | 0.25 SOL              | 1.25 SOL       |
| _About_   | _$3_           | _$13 to $15_          | _$66 to $73_   |

Dollar values use the prices of 2026-12-22 (CoinGecko, matching Coinbase): ETH $1,464, BNB $441, SOL $57, POL $0.054. The first draft's figures for POL, BNB and SOL were worth between $1 and $9 per transaction; these are worth about the same everywhere.

- **They are fixed amounts of the coin, not dollars.** Hilo doesn't follow the price, so a wrong or manipulated price can never raise a limit. If a coin's price changes a lot, you change the limit.
- **Each limit counts per wallet and per network**, as today. Two wallets on two networks can spend up to four times the 24 h amount.
- **What each number does:**
  - _Password above:_ up to this amount, a click confirms a send you are present for. Above it, the dialog asks for the mainnet password.
  - _Per transaction:_ you can still go above it with the password. A schedule or a rule can't (unless the rule overrides limits, C1), so this is the real ceiling for automation.
  - _Per 24 h:_ the same, for the sum of the last 24 hours. Network fees count, at their worst case.
- **Tokens (USDC, USDT and the rest) have no default limit.** You can send them with the password each time, but a schedule or rule that spends one is refused until you set a limit for it. The form says so and lets you set it there, with the same password. Selling ETH for USDC needs only the ETH limit.
- When you set a limit for a token, its password threshold is a fifth of the limit per transaction, the same proportion as above.
- Limits are already stored per chain, so a testnet limit never changes a mainnet one. Changing a mainnet limit or threshold needs the mainnet password.
- **MEV-protected sending where it exists.** The exact endpoints are taken from each provider's official docs when this is built, recorded with their sources, and set in `.env` (no URL from memory, per the project rules):
  - **Ethereum:** a protected RPC (Flashbots Protect) in `ETHEREUM_PROTECT_RPC_URL`. Without one, the dialog says the transaction goes to the public mempool.
  - **Base, Optimism and Arbitrum:** transactions go to the provider RPC. These networks order transactions through a sequencer with no public mempool; the dialog says so.
  - **Polygon and BNB Chain:** an optional `<NETWORK>_PROTECT_RPC_URL`. Without one, the dialog says "public mempool".
  - **Solana:** swaps use Jupiter's own transaction and priority-fee settings. An optional protected sender (`SOLANA_PROTECT_RPC_URL`) is used when set.

### B5. Routing

- **Solana mainnet:** Jupiter with every venue. The fork's venue list (`FORK_VENUES`: venues whose prices live in on-chain accounts, ADR-0022) applies to the fork only. The API key is the existing `JUPITER_API_KEY`, as a server key limited to Swap and Price.
- **EVM:** the existing V3 adapters (Uniswap V3 and the per-network exchanges of ADR-0024), with the mainnet deployments the forks already use.
- **Off in the first mainnet version** (the owner's decision 5): Create Token, Mint To, Revoke Authority, Graduate Token, and trading directly on a launchpad's curve or PumpSwap. A launch is public and can't be undone. A launchpad token can still be bought or sold when Jupiter has a route for it.
- **Bundle is off on mainnet too.** It has only ever run against Surfpool's imitation of Jito's service (ADR-0023 §9), which can't prove tips or landing.
- In Mainnet mode these blocks show an error that says so before the script runs. `docs/PLAN.md` lists what enabling them later needs.

### B6. Schedules on mainnet

Same model as ADR-0019, with these differences. They arrive with Part C, because a 30-day schedule needs its resume and its warnings (C4):

- **Expiry:** 12 h by default, **30 days at most**. The form offers 12 h, 24 h, 7 days and 30 days, and says how many runs each covers: "30 days covers 4 runs, the last on Mon 18 Jan". It warns when the choice covers none or only one.
- **Amounts:** per transaction, never above the network's limit; and in total for the whole life of the grant. A grant above the limit is refused when you create it, with the limit named, instead of failing at its first run.
- **Creating, renewing or resuming** one needs the **mainnet** password (C4).
- **Telegram:** each scheduled mainnet transaction is reported when Telegram is set up. If it isn't, the schedule card says that no notification will be sent.

The 30-day maximum also applies to grants on forks and testnets (7 days today).

## Part C: auto-signing policies

### C1. What a rule is

A **policy** (shown as a "rule") lets the runner authorize a transaction without a dialog when the transaction matches every field of the rule:

| Field                    | Matches                                                                                                | Default                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| Networks                 | A list, or "all test networks" / "all mainnets" (never both in one rule)                               | required                                                   |
| Wallets                  | A list, or "any wallet of this vault"                                                                  | required                                                   |
| Actions                  | transfer, swap, approve (exact amounts only), token creation, bundle, batch sell, close token accounts | required                                                   |
| Tokens                   | A list (by chain address or mint), or any                                                              | any                                                        |
| Recipients               | An allow-list, "my own wallets", or both (for transfers)                                               | own wallets                                                |
| Scripts                  | A list of saved scripts, optionally pinned to their current version (`behaviorHash`)                   | any                                                        |
| Max per transaction      | Per token                                                                                              | required                                                   |
| Max per 24 h             | Per token, a rolling window charged in the spend ledger with the rule's ID                             | required                                                   |
| Max in total             | Per token, for the rule's whole life                                                                   | optional; required beyond 7 days                           |
| Expiry                   | A date                                                                                                 | 24 h; at most 7 days, or 30 days for a narrow rule (below) |
| Override spending limits | Off by default. On: the rule's own caps apply instead of the network's limits                          | off                                                        |

**How long a rule may last** depends on how much it allows, on mainnet and on test networks alike:

| Rule                          | At most | Why                                                                                                                                                                                                  |
| ----------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Narrow**                    | 30 days | One wallet, one network, listed actions and listed tokens, each with a maximum per transaction, per 24 h and in total. The most it can ever spend is known when you create it, and the form shows it |
| **Schedule grant**            | 30 days | Always narrow: also one script, pinned to the version you approved, and a total budget                                                                                                               |
| Any other rule                | 7 days  | Something is "any" or "all", or has no total                                                                                                                                                         |
| **"Auto-approve everything"** | 7 days  | The broadest rule there is                                                                                                                                                                           |

The form says which one a rule is and, when it isn't narrow, what to change to make it last longer.

**Matching is a pure function** over the request the pipeline built (chain, wallet, decoded action, token, amount, recipient, script, run) plus the rule and its ledger. It returns the matching rule or nothing.

- Calldata and Solana instructions are decoded the way grants already decode them (ADR-0019, ADR-0022 §7).
- A call that can't be decoded matches no rule, except "Auto-approve everything" (C2).
- When several rules match, the most specific one wins (fewest "any" fields), and its caps are charged.
- Some things are **never** auto-signed:
  - changing limits, rules, grants or the kill switch;
  - showing the words;
  - an unlimited approval;
  - anything the simulation failed or couldn't run;
  - on mainnet, what B5 turns off.
- Create Token and Bundle needed someone present until now (ADR-0023 §10). On forks and devnet a rule may allow them, if it names them. Schedule grants still may not.

### C2. "Auto-approve everything"

- A preset rule with every field set to "any", **off by default**.
- On mainnet it suggests a daily cap in dollars (below), which the user can remove. Other caps are optional (per transaction, per 24 h, per token). It has an expiry: 24 h by default, **7 days at most** on every network.
- **Spending limits still apply**, unless you turn on the override: a send above a limit, or of a token without one, still asks for the password (or is refused when nobody is there).
- Enabling it on test networks takes the development password.
- Enabling it on **mainnet** takes the mainnet password. It expires on its own.

#### The daily cap in dollars (mainnet)

The network limits count per wallet and per network, so they multiply: ten wallets on seven networks could spend seventy times the amount for one. So on mainnet this preset also suggests **one cap for everything it signs in any 24 hours, across all wallets and networks, in US dollars**.

- **Suggested, not required.** Prefilled at **$100**; the user can change or remove it, with the mainnet password.
- **What counts:** the value of everything that leaves a wallet, network fees (at their worst case) and account rent included. What a swap brings back is not subtracted.
- **When:** at signing, in one step with the check, so two sends at the same moment can't both use the last dollars. A transaction that then fails still counts.
- **It can't be reset** by turning the preset off and on, by renewing it, by pausing, or by a restart: it counts what was auto-signed under it in the last 24 hours, from the ledger, whichever time it was turned on.
- **When it is reached,** the usual dialog appears and says so. Nothing else changes.

How a transaction gets its value:

| What leaves the wallet                   | Value                                                                                                                     |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The network's coin, and its wrapped form | Its US dollar price: a Chainlink feed read on chain, and for SOL also Jupiter's price. The higher one, when there are two |
| The stablecoins in Hilo's own list       | 1 dollar each, never less                                                                                                 |
| Another token on Solana                  | Jupiter's price, which leaves out tokens without a reliable one                                                           |
| Another token on an EVM network          | Unknown                                                                                                                   |

- **With the cap on: no value, no auto-signing.** If a price can't be read, is older than its feed allows, or the token's value is unknown, the preset doesn't sign: the usual dialog asks, and says which price is missing. A run with nobody there is refused instead, as always.
- Rounding is always up. Prices are exact decimals, never floats (ADR-0006).
- A price is used for this cap only. It can stop an automatic signature, never allow one that another limit refuses.
- Feed addresses come from Chainlink's official pages, are recorded with their source, and are checked on chain before use, like every contract.

The cap belongs to this preset. Other rules already name their wallets, networks and amounts; their form shows the most they can spend per day in total.

### C3. Where it sits in the pipeline

The order: validate → simulate (**must succeed**) → spending limits (unless the rule overrides them, within its caps) → **authorize: a matching active rule issues a one-use authorization of level `policy`, naming the rule; otherwise the usual dialog** → sign → journal → broadcast.

- The authorization is still bound to the digest of the exact transaction (ADR-0019), and the rule's budget is charged under the wallet's nonce lock, as grants are.
- **A matching rule or grant replaces the password threshold** (B4), because you already gave the password for it when you created it. Otherwise a weekly buy of 0.005 ETH would be refused: it is above the 0.002 ETH threshold, and nobody is there to type.
- **It doesn't replace the spending limits.** A request above a limit gets the dialog with the password, unless the rule overrides limits.
- For scheduled runs (nobody there), a missing match means a refusal, as today.

### C4. Keys, pausing and resuming

A rule that is **active** needs its wallets' keys without a dialog.

- Activating a rule (creating, editing, renewing or resuming it) takes the vault password. The runner then derives the keys of the wallets in scope and holds them **in memory only**, as grants do today.
- "Any wallet of this vault" holds the keys of the wallets that exist at activation. A wallet created later is covered after the next resume.
- Rules are **stored** in the database (a new `policies` table), with what they have spent, and never with keys.

**What pauses a rule or a schedule:**

| Event                                                                     | What happens                                                                                | To continue                        |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------- |
| The runner restarts (also a PC restart, a shutdown, an update or a crash) | Its key is gone, so everything is paused                                                    | Resume, with the password          |
| You lock the vault by hand                                                | Every rule and schedule of that vault is paused                                             | Resume, with the password          |
| Kill switch                                                               | Every rule and schedule is paused, and every run stops                                      | Reset the kill switch, then resume |
| You pause it                                                              | Only that one                                                                               | Resume, with the password          |
| Auto-lock, or closing the browser                                         | Nothing: it keeps running                                                                   | —                                  |
| The PC sleeps                                                             | Nothing runs while it sleeps. On waking, a schedule runs once for the latest time it missed | —                                  |
| The script changes                                                        | Only its schedule, and rules pinned to that version                                         | Review it and renew                |
| 3 failed runs in a row                                                    | Only that schedule                                                                          | Fix the script, then renew         |
| It expires                                                                | It ends, and its key is wiped                                                               | Renew                              |

#### After a restart, step by step

What happens on its own:

1. Hilo doesn't start with the computer. **Until you run `pnpm start`, nothing is scheduled and nothing can be signed.**
2. When the runner starts, every rule and schedule comes back **paused**: "The runner restarted". If Telegram is set up, one message lists them. It can only be sent once the runner is running again, not when the PC goes down.
3. Runs that came due while Hilo was off or paused count as **missed** (it looks back 8 days). They are never run late on their own: a buy meant for Monday doesn't happen on Thursday without you.
4. A run the restart cut off shows as **Interrupted** in Run History. Nothing is signed twice: a transaction already signed is looked up on the network, not signed again.

What you do:

1. Run `pnpm start` and open its link.
2. A notice says "2 schedules and 1 rule are paused since the restart". Click **Review and resume**.
3. The list shows each one in words, with what's left: "Weekly DCA · Base MAINNET · Main · up to 0.01 ETH per run · 0.03 of 0.05 ETH left · until 21 Jan". Untick any you don't want.
4. Type the vault password (one per vault) and click **Resume**.
5. To make up for a missed run, open the script and run it yourself. For an interrupted one, use **Resume** in Run History. Both ask you to confirm each transaction, as any run you start.

**Resume continues; renew starts again:**

- **Resume** keeps the expiry and what was already spent, so restarting never gives a rule more money or more time.
- **Renew** sets a new expiry and new budgets.

What this changes from today: "Grant again" opens each script, and starts a full new budget and a new expiry every time, because what was spent lived only in memory. Storing it, with the hash of the script you approved, is what makes resuming several at once safe. If a script has changed since, it can't be resumed from the list: you open it, review it and renew.

#### Warnings before a rule expires

| The rule lasts           | You are warned                                     |
| ------------------------ | -------------------------------------------------- |
| More than 7 days         | 3 days before, and 1 day before                    |
| More than 1 day, up to 7 | 1 day before                                       |
| 1 day or less            | 1 hour before (not for rules shorter than 3 hours) |

- **A schedule also warns after its last run before the expiry:** "Weekly DCA ran for the last time under this grant. It expires on 21 Jan, before the next run on 25 Jan."
- **Where:** the top-bar indicator changes to "Expires in 3 days", the rule's card gets a **Renew** button, the console logs it, and Telegram gets a message if it is set up.
- Each warning is sent once. If Hilo was off at that moment, it comes at the next start. A paused rule warns too.
- Nothing renews on its own.
- Expiry ends a rule and wipes its keys. It stays listed as "Expired" until you renew or delete it.

### C5. How grants and policies relate

**A schedule grant becomes a policy of kind `schedule`.** It is the same engine, with the fields a grant has today:

- one script pinned by hash;
- one wallet and one network;
- actions (transfers, plus swaps if allowed);
- recipients and budgets (per transaction and total);
- an expiry, at most 30 days.

Concretely:

- `Grants` becomes the policy engine, and its tests carry over.
- The Schedules tab keeps creating and showing them. What changes there: up to 30 days, the runs covered, the expiry warning, and Resume next to Renew (C4).
- The Auto-signing page lists them under "From schedules", read-only there.
- There is nothing to migrate: today's grants live in memory and end with the restart that installs this. Existing schedules come back paused, as after any restart, and need one renewal.

A scheduled run may also match a user rule. The schedule's own policy is checked first, so a schedule never needs more than its grant allowed.

### C6. UI

- **Settings → Auto-signing**, in a new Settings dialog opened from the top bar (Hilo has no settings page yet). It has:
  - the list of rules, each with state (active, paused, expired), what it matched today and what's left of its caps;
  - create and edit forms with the fields of C1, plus a sentence that says what the rule allows in words;
  - pause, resume, renew, delete and "Pause all".
- **A persistent indicator** in the top bar while any rule is active:
  - amber "Auto-signing: 2 rules", with time left on the shortest;
  - red and pulsing (static under reduced motion) "AUTO-SIGNING ON MAINNET" when a mainnet rule is active.
  - A click opens the page.
- **History and console:** every auto-signed transaction carries "Matched rule: ‹name›" (and the rule's ID in the journal's summary). The console prints the same.

### C7. Tests

- **Matching:** every field alone and together; specificity; undecodable calls; tokens and recipients; scripts pinned by hash.
- **Caps:** per transaction, per 24 h and in total, ledger windows, and concurrent requests under the nonce lock. A restart followed by a resume keeps what was spent and the expiry.
- **Expiry, pause, resume, and every event in C4's table.** Each warning is sent once, also when its time passed while the runner was off. A rule that isn't narrow can't be created, edited or renewed for more than 7 days.
- **The daily cap in dollars:** it adds up across wallets, networks and both chain families; two sends at once; the exact edge; fees and rent; turning the preset off and on, renewing and restarting don't reset it; spends older than 24 h leave it. A missing, stale or zero price and an unknown token each lead to the dialog, and to a refusal when nobody is there.
- **Never auto-signed:** a property test over generated requests in which only requests inside an active rule ever get a `policy` authorization. There are explicit cases for a failed simulation, a request above a limit without an override, an unlimited approval, the other vault's wallets, and an expired or paused rule.
- **The `write-paths` and leak tests extended:** policy authorizations are minted only by the broker, and no rule, key or password appears in responses or logs.
- All of this on forks, testnets and fake chains. **Nothing is ever sent on mainnet by us.**

## Rejected options

- **One seed for both, with mainnet wallets at other indexes:** a single leak or mistaken export exposes both, and the reset (Part A) couldn't be clean.
- **Mainnet without a provider RPC, on public endpoints:** nonces and broadcasts on lagging, rate-limited endpoints cause the stuck and duplicate states that M5 had to design around.
- **"Stay unlocked" instead of policies:** rejected again for the reasons in ADR-0019. A rule says what may be signed; an unlocked vault signs anything.
- **Rules matched in the editor:** the editor is not trusted to decide (a stolen session could), so only the runner matches.

## Decisions by the owner (2026-12-22)

1. The mainnet password must differ from the development one.
2. The 0.002 ETH-equivalent password threshold, and the default limits per network (the table in B4).
3. The network's name, typed for the first mainnet send of each session. _(Dropped on 2026-12-27.)_
4. Narrow rules and schedule grants may last up to 30 days, with a required maximum in total beyond 7 days. Everything else, "Auto-approve everything" included, lasts at most 7. A warning comes before a rule expires (C1, C4).
5. Token creation, launchpads and Bundle stay off in the first mainnet version (B5). `docs/PLAN.md` says what enabling them needs.
6. Resuming after a restart keeps the expiry and what was already spent (C4).
7. "Auto-approve everything" on mainnet has one 24 h cap across all wallets and networks, in US dollars: $100 unless changed. What can't be valued isn't auto-signed (C2). _(Since 2026-12-27 the cap is suggested, and can be removed.)_
8. **Mainnet sending stays locked until the independent review is finished.** Parts B and C ship with a constant in the code that refuses every mainnet signature and broadcast, whatever the settings say. Only the review's PR removes it. _(Unlocked on 2026-12-27, before Part C: see the amendment.)_

## Consequences

- Mainnet is possible, and its seed, UI, limits and rules are visibly separate from testing.
- Automation no longer needs a dialog for what the owner allowed in advance. Everything else still asks, and the kill switch, a lock and a restart stop all of it.
- A 30-day schedule still depends on the PC being on and on resuming it after each restart. That is the price of never storing a key that can sign by itself.
- More surface to review: the review asked for in Track 2 covers the mainnet vault, the mainnet pipeline paths, the reset and the policy engine before the track is called done.
