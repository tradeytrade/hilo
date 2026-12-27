# 0024. Arbitrum, Optimism, Polygon and BNB Chain

- Status: Accepted (2026-12-20), with two additions from the owner (below)
- Date: 2026-12-20

## Context

Hilo's EVM side was built for one network. Today:

- a mode picks the network: Fork is always Base and Testnet is always Base Sepolia (`RUN_NETWORKS`);
- there is one local fork, chain 31337 on port 8545;
- "ETH" is written into fee texts, limits, templates and the schedule form;
- Uniswap V3 is the only DEX.

This adds Arbitrum, Optimism, Polygon and BNB Chain, each with a testnet and a local fork of mainnet
state. Mainnet stays disabled: it gets names in the registry, as Base has, and no RPC entry.

### What was measured

"Measured" means throwaway scripts run on 2026-12-20, outside the repository. Public networks
were only read. Swaps ran on local anvil forks with an invented, impersonated address.

| Question                                                   | Result                                                                                                                      |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Do the official addresses have code?                       | Yes, all of them, on the 4 mainnets and 3 testnets below. Each router, quoter and position manager names the listed factory |
| Can anvil fork each network from a public RPC?             | Yes, all four. Three started in 0.8–1.5 s. Polygon took 27 s through PublicNode and 1.1 s through dRPC                      |
| Does a native → stablecoin → native round trip work there? | Yes on all four, with the calldata `buildSwap` already makes                                                                |
| Does PancakeSwap accept that same calldata?                | Its **Smart Router** does, including the deadline and the unwrap. Its "SwapRouter (v3)" is another contract, not tried      |
| Is Hilo's gas margin (+20 %) enough?                       | Yes, but barely on BNB Chain. See §3                                                                                        |
| Do the testnets have pools to trade in?                    | ETH/USDC on Arbitrum Sepolia and OP Sepolia: yes, at unrealistic prices. BNB testnet: not checked                           |

Share of 30-day DEX volume (DefiLlama's API, 2026-12-20):

| Network   | Uniswap V3 | Others of note                                                                             |
| --------- | ---------- | ------------------------------------------------------------------------------------------ |
| Arbitrum  | **49.1 %** | Slipstream 14.8 %, Uniswap V4 11.4 %                                                       |
| Optimism  | 21.5 %     | Slipstream 28.9 %, EtherFi Cash 29.4 %                                                     |
| Polygon   | 8.3 %      | Polymarket 44.5 % (a prediction market, not token swaps), Metric 17.4 %, Uniswap V4 15.3 % |
| BNB Chain | 4.9 %      | **PancakeSwap V3 48.7 %**, PancakeSwap Infinity 16.7 %                                     |

## Decision

### 1. DEX per network

| Network                | Venue              | Why                                                                                                  |
| ---------------------- | ------------------ | ---------------------------------------------------------------------------------------------------- |
| Arbitrum, and Sepolia  | Uniswap V3         | The largest venue                                                                                    |
| Optimism, and Sepolia  | Uniswap V3         | Not the largest, but 0.1 ETH bought 154.40 USDC, against 154.43 on Arbitrum at about the same moment |
| Polygon                | Uniswap V3         | The largest venue our adapter can use; V4 is bigger but is a different contract design               |
| BNB Chain, and testnet | **PancakeSwap V3** | Ten times Uniswap V3's volume there, and the same calldata                                           |
| Polygon Amoy           | **None**           | Neither Uniswap (its page and `deployments.json`) nor PancakeSwap lists a deployment                 |

PancakeSwap V3 is a fork of Uniswap V3, so it needs no second adapter. `UNISWAP_V3` becomes
`V3_DEXES`: the same table, plus a venue name ("Uniswap V3", "PancakeSwap V3") and its fee tiers.
PancakeSwap's are 0.01, 0.05, **0.25** and 1 %, where Uniswap has 0.3 %. The confirmation dialog, the
console, the safety check and errors name the venue. Schedule grants keep allowing exactly one
router: the network's own.

On Amoy, Transfer, balances and limits work. Buy, Sell, Sell Batch, Get Token Price and the Token
Safety Check say: "Hilo has no exchange on Polygon Amoy. Use the Polygon fork to try swaps."

Not now: Slipstream and Uniswap V4. Each would be a new adapter, and the prices above do not call
for one.

#### Addresses

Read on 2026-12-20 from the official pages. The rules of ADR-0020 apply: one typed table with its
source, and bytecode checked before first use. New: the check also asks the router for its
`factory()` and `WETH9()` and refuses a mismatch, which would catch a wrong address that has code.

**Uniswap V3**, from `https://developers.uniswap.org/docs/protocols/v3/deployments/` +
`v3-arbitrum-deployments`, `v3-optimism-deployments` and `v3-polygon-deployments`:

| Contract                   | Arbitrum, Optimism, Polygon                  | Arbitrum Sepolia                             | OP Sepolia                                   |
| -------------------------- | -------------------------------------------- | -------------------------------------------- | -------------------------------------------- |
| UniswapV3Factory           | `0x1F98431c8aD98523631AE4a59f267346ea31F984` | `0x248AB79Bbb9bC29bB72f7Cd42F17e054Fc40188e` | `0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24` |
| QuoterV2                   | `0x61fFE014bA17989E743c5F6cB21bF9697530B21e` | `0x2779a0CC1c3e0E44D2542EC3e79e3864Ae93Ef0B` | `0xC5290058841028F1614F3A6F0F5816cAd0df5E27` |
| SwapRouter02               | `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` | `0x101F443B4d1b059569D643917553c771E1b9663E` | `0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4` |
| NonfungiblePositionManager | `0xC36442b4a4522E871399CD717aBDD847Ab11FE88` | `0x6b2937Bde17889EDCf8fbD8dE31C3C2a70Bc4d65` | `0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2` |

The OP Sepolia page lists two sets. This is the one its router belongs to: the router's `factory()`
returns it, and the other set ("SDK-Core") has another factory.

**PancakeSwap V3**, from <https://developer.pancakeswap.finance/contracts/v3/addresses>:

| Contract                   | BNB Chain                                    | BNB testnet                                  |
| -------------------------- | -------------------------------------------- | -------------------------------------------- |
| PancakeV3Factory           | `0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865` | the same                                     |
| QuoterV2                   | `0xB048Bbc1Ee6b733FFfCFb9e9CeF7375518e25997` | `0xbC203d7f83677c7ed3F7acEc959963E7F4ECC5C2` |
| Smart Router               | `0x13f4EA83D0bd40E75C8222255bc855a974568Dd4` | `0x9a489505a00cE272eAa5e07Dba6491314CaE3796` |
| NonfungiblePositionManager | `0x46A15B0b27311cedF172AB29E4f4766fbE7F4364` | `0x427bF5b37357632377eCbEC9de3626C71A5396c1` |

**Wrapped native coins and stablecoins.** Wrapped coins are from the same Uniswap pages, the BNB one
also from PancakeSwap's token list (<https://tokens.pancakeswap.finance/pancakeswap-extended.json>).
USDC is from [Circle](https://developers.circle.com/stablecoins/usdc-contract-addresses).

| Network          | Wrapped native                                    | Default stablecoin                                                         |
| ---------------- | ------------------------------------------------- | -------------------------------------------------------------------------- |
| Arbitrum         | WETH `0x82aF49447D8a07e3bd95BD0d56f35241523fBab1` | USDC `0xaf88d065e77c8cC2239327C5EDb3A432268e5831`                          |
| Optimism         | WETH `0x4200000000000000000000000000000000000006` | USDC `0x0b2C639c533813f4Aa9D7837CAf62653d097Ff85`                          |
| Polygon          | WPOL `0x0d500B1d8E8eF31E21C99d1Db9A6444d3ADf1270` | USDC `0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359`                          |
| BNB Chain        | WBNB `0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c` | **USDT** `0x55d398326f99059fF775485246999027B3197955` (PancakeSwap's list) |
| Arbitrum Sepolia | WETH `0x980B62Da83eFf3D4576C647993b0c1D7faf17c73` | USDC `0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d`                          |
| OP Sepolia       | WETH `0x4200000000000000000000000000000000000006` | USDC `0x5fd84259d66Cd46123540766Be93DFE6D43130D7`                          |
| Polygon Amoy     | —                                                 | USDC `0x41E94Eb019C0762f9Bfcf9Fb1E58725BfB0e7582`                          |
| BNB testnet      | read from the router's `WETH9()`                  | —                                                                          |

Circle's page lists no USDC for BNB Chain: the one there is a Binance-pegged token. Both it and USDT
have **18 decimals** there, not 6. Hilo already reads decimals from the chain, so nothing may assume 6.
PancakeSwap's page does not list the wrapped coin of BNB testnet; its official router, quoter and
position manager all name `0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd`, so it is read from there.

### 2. Networks and modes

A script picks a **network** (Base, Arbitrum…), and the mode picks which version of it:

| Network            | Gas token  | Fork: chain ID and port | Testnet (chain ID)          | Mainnet ID (locked) |
| ------------------ | ---------- | ----------------------- | --------------------------- | ------------------- |
| Base               | ETH        | 31337 · 8545            | Base Sepolia (84532)        | 8453                |
| Arbitrum           | ETH        | 31338 · 8546            | Arbitrum Sepolia (421614)   | 42161               |
| Optimism           | ETH        | 31339 · 8547            | OP Sepolia (11155420)       | 10                  |
| Polygon            | POL        | 31340 · 8548            | Polygon Amoy (80002)        | 137                 |
| BNB Chain          | BNB (tBNB) | 31341 · 8549            | BNB testnet (97)            | 56                  |
| Ethereum           | ETH        | —                       | Ethereum Sepolia (11155111) | —                   |
| Solana (no change) | SOL        | 8899                    | Solana Devnet               | —                   |

- **Every fork has its own chain ID.** Hilo identifies an EVM token, a limit, a nonce and a spent
  amount by chain ID, so two forks sharing 31337 would mix their money. 31338–31341 are unused in
  viem and in the chainid.network registry, and `assertSafeForkChainId` still guards them (ADR-0010).
- **Several forks can run at once:** `pnpm fork arbitrum bnb` and
  `pnpm start --fork arbitrum,bnb`. Without a name it is Base, as today. A fork that is not running
  says which command starts it.
- **Keys:** `RUN_NETWORKS` (per family) becomes one list of networks with their versions. Existing
  keys do not change, so old scripts load as they are.

| Network   | Fork reads from (default)             | Testnet RPC (default)                       | Explorer (testnet)                      | Faucet (from the network's docs)                                        |
| --------- | ------------------------------------- | ------------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------- |
| Arbitrum  | `https://arb1.arbitrum.io/rpc`        | `https://sepolia-rollup.arbitrum.io/rpc`    | `https://sepolia.arbiscan.io`           | To confirm in step 1: the docs page I tried is gone                     |
| Optimism  | `https://optimism-rpc.publicnode.com` | `https://sepolia.optimism.io`               | `https://sepolia-optimism.etherscan.io` | [Optimism](https://console.optimism.io/faucet)                          |
| Polygon   | `https://polygon.drpc.org`            | `https://polygon-amoy.drpc.org`             | `https://amoy.polygonscan.com`          | [Polygon](https://faucet.polygon.technology)                            |
| BNB Chain | `https://bsc-dataseed.bnbchain.org`   | `https://bsc-testnet-dataseed.bnbchain.org` | `https://testnet.bscscan.com`           | [BNB Chain](https://testnet.bnbchain.org/faucet-smart) (0.3 tBNB a day) |

All are optional in `.env`: `ARBITRUM_RPC_URL`, `OPTIMISM_RPC_URL`, `POLYGON_RPC_URL` and
`BNB_RPC_URL` (fork sources), `ARBITRUM_SEPOLIA_RPC_URL`, `OP_SEPOLIA_RPC_URL`,
`POLYGON_AMOY_RPC_URL` and `BNB_TESTNET_RPC_URL`, and `HILO_<NETWORK>_FORK_RPC_URL` for another port.

### 3. Fees and amounts

- **Symbols** come from the network everywhere, not "ETH".
- **Fee model:** one for all, EIP-1559 as now. Each network reported sane values: BNB has a base fee
  of 0 and a tip of 0.05 gwei, Polygon a tip of about 26 gwei, Arbitrum a tip of 0.
- **OP Stack data fee.** Optimism and Base also charge for publishing data to Ethereum, which Hilo
  does not count today. It was about 0.6 % of a swap's fee on Optimism and 0.1 % on Base. Both
  testnets will add it to "Network fee (at most)", the balance check and the history, from the
  chain's own `GasPriceOracle`. This also corrects Base Sepolia.
- **Gas margin on BNB Chain: +40 %** instead of +20 %. PancakeSwap pools also update farming rewards, so
  the same swap needed 179,351 gas in one estimate and 203,685 in the next, 13 % more. Without a
  margin it ran out of gas. Unused gas is not charged.
- **Amounts follow the coin's value.** 1 POL is about 0.06 USD, so limits made for ETH would ask for the
  vault password on every transfer, and a 0.01 POL safety check buys 0.0006 USDC, too little to
  measure a tax. Each network gets one scale: 1 for ETH and BNB, 1,000 for POL.

| Default                         | ETH, BNB    | POL           |
| ------------------------------- | ----------- | ------------- |
| Limit per transaction / 24 h    | 1 / 5       | 1,000 / 5,000 |
| "Add play money" on a fork      | 10          | 10,000        |
| Schedule budget per tx / total  | 0.01 / 0.05 | 10 / 50       |
| Safety check: spend             | 0.01        | 10            |
| Safety check: pool blocks below | 0.1         | 100           |
| Template amount                 | 0.001       | 1             |

### 4. The editor

**Network selector.** The mode switch stays. The selector next to it lists the networks, each with its
icon, and shows the version the mode gives: "Arbitrum" in Fork, "Arbitrum Sepolia" in Testnet. Seven
entries, not fifteen. In Fork mode a network whose fork is not running is marked, with the command to
start it. Ethereum is offered in Testnet and Simulation only.

**Changing the network moves the script**, as one undo step:

- Chain blocks and native-coin amounts that pointed at the old network now point at the new one, and
  so does the network's default stablecoin. The numbers stay as you typed them.
- Any other token has another address on another network, so its block gets an error: "This token is
  on Base. Paste its address on Arbitrum."
- A Chain block set to a different network on purpose is left alone, so one script can still use two.

**Wallets.** EVM wallets have the same address on every EVM network, so the list stays one list. Its
network follows the script's, and can be changed by hand. Only that network's balances are read, so
more networks do not mean more requests. An empty wallet on a testnet shows a link to its faucet.

**Schedules** use the same selector, and each row shows the network's icon and name. A grant stays
bound to one network. **Limits** stay per network and token, under the network's name, with the
defaults above.

**Templates** stay one set. The EVM ones are built for the selected network with its coin, scaled
amount and stablecoin ("buy USDT with 0.001 BNB"). On Amoy, the ones that swap are disabled and say why.

**Errors** say what is wrong and what to do:

| Case                           | Message                                                                                           |
| ------------------------------ | ------------------------------------------------------------------------------------------------- |
| No contract at the address     | "0x8335…2913 is not a token on Arbitrum. Tokens have a different address on each network."        |
| Known token of another network | "… It is USDC on Base. On Arbitrum, USDC is 0xaf88…5831."                                         |
| No pool                        | "PancakeSwap V3 has no pool for BNB and TEST on BNB Chain. Try another pair, or check the token." |
| No DEX                         | The Amoy message in §1                                                                            |
| Fork not running               | "The Arbitrum fork is not running. Start it with `pnpm fork arbitrum`."                           |

**Icons:** each network's own logo as an inline SVG, from its official brand page, with the source
recorded. No new dependency.

**Simulation** gets prices for POL and BNB, and the same networks.

### 5. Tests

- **Unit:** the network table (unique IDs, ports and keys, safe fork IDs, a source for every address),
  moving a script between networks, scaled defaults, the data fee, errors, and the editor's selector.
- **Fork, one suite for every network:** address checks, a transfer, a buy, a sell, a token without a pool,
  the safety check, and a scheduled swap within its grant.
- **CI:** the fork suite runs as one job per network, so a slow public RPC fails one named job and the
  jobs run at the same time. Without a secret it uses the public RPC above rather than skipping, so a
  network can never go untested silently. `ARBITRUM_RPC_URL`, `OPTIMISM_RPC_URL`, `POLYGON_RPC_URL` and
  `BNB_RPC_URL` are optional secrets. The public RPCs worked from the development PC; from GitHub they
  are untested, and that is the first thing to try. If one refuses, its secret becomes required.

### 6. The real testnet transfer

On **Polygon Amoy**: it is the most different from Base Sepolia (another coin, a real minimum tip), and
it is the network whose swaps cannot be tested, so a real transfer is worth most there. The owner
funds a wallet of their vault and approves the transfer in Hilo.

## Consequences

- Adding another EVM network with a Uniswap V3 style DEX becomes one table entry, its icon and a CI job.
- `packages/chain/src/uniswap/` is renamed to `v3-dex/`, since it is no longer only Uniswap.
- Balances of all networks at once are not shown; that would multiply requests to public RPCs.
- Swaps on testnets only prove that the transaction works: their prices mean nothing.
- Forks do not reproduce Arbitrum's and the OP Stack's own fees, so the data fee is tested with a fake
  chain and read from the real testnets.

## The owner's answers and additions

All five questions were answered as recommended:

1. PancakeSwap V3 on BNB Chain; no swaps on Polygon Amoy, transfers only.
2. Changing a script's network also moves its native coin and default stablecoin, as one undo step. Other
   tokens show an error that asks for the new address.
3. Fork tests in CI fall back to public RPCs when a secret is missing, with retries. If that gets
   flaky, the owner adds provider secrets.
4. The official logos are downloaded, following each brand's guidelines, with the source and license of
   each in `apps/editor/src/networks/logos/README.md`.
5. The real testnet transfer runs on Polygon Amoy.

Two additions:

- **The OP Stack L1 data fee** (Optimism and Base) is part of the fee in estimates, the confirmation
  dialog and spending limits, so the fee shown is the real one. The fee comes from the chain's own
  `GasPriceOracle`, with 50 % on top for changes before the transaction lands. The receipt gives what
  was paid.
- **A future adapter:** Aerodrome (Base) and Velodrome (Optimism) are the largest exchanges of their
  networks for many tokens. They are not Uniswap V3 deployments, so they need an adapter of their own
  beside `v3-dex/`. Not built now.

## What building it changed

- **Network fees count toward the native coin's 24-hour limit**, at their worst case and with the data fee.
  They do not count toward the per-transaction limit, which is about what the transaction moves. Before,
  EVM limits ignored fees, although schedule budgets already counted them.
- **A script is kept with its network's fork** and moved to the mode's version when a run starts or a
  schedule is made. If something does not fit there, the run is refused before it starts, with the reason.
- **The Wallet block's wallet** is only an ID in the script, so moving between EVM and Solana left a
  wallet of the wrong family unnoticed. Validation in the editor now knows each wallet's family.
- **"No pool" is not said when the RPC failed.** The quoter used to read any error as a missing pool.
- **The Optimism fork reads from PublicNode.** Optimism's own public RPC and dRPC both refused a swap's
  burst of reads (HTTP 429) in three runs out of three; PublicNode worked in three out of three.
- **A rate-limited fork says so.** Anvil's failed read looked like a contract's revert, so Hilo blamed the
  token. It now names the source RPC and the setting that replaces it.
- **The Polygon fork reads from dRPC**, because PublicNode took 27 s to start one.
