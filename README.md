<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/logo-dark.svg">
    <img src="docs/assets/logo-light.svg" alt="Hilo" height="96">
  </picture>
</p>

<p align="center"><strong>Wallet automations you can see.</strong><br>
A local, visual editor for Ethereum networks and Solana. Your keys stay on your computer.</p>

<p align="center">
  <a href="https://github.com/tradeytrade/hilo/actions/workflows/ci.yml"><img src="https://github.com/tradeytrade/hilo/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="https://github.com/tradeytrade/hilo/actions/workflows/integration.yml"><img src="https://github.com/tradeytrade/hilo/actions/workflows/integration.yml/badge.svg?branch=main" alt="Integration tests"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/status-experimental-orange" alt="Status: experimental">
  <img src="https://img.shields.io/badge/mainnet-use%20at%20your%20own%20risk-red" alt="Mainnet: use at your own risk">
</p>

![The Hilo editor: a script that checks a token every hour and buys it only if it passes](docs/assets/editor.png)

> [!WARNING]
> **Hilo is experimental and has not been audited by an outside party.** It can send on mainnet, once you
> turn that on. You use it **at your own risk, with no warranty** ([license](LICENSE)): what it sends is your
> responsibility, and a transaction cannot be undone. Do not use it with money you cannot afford to lose.

You drag blocks onto a canvas and connect them with wires: white wires set the order, colored wires
carry values. Then you simulate the script, run it on a local copy of a network, and try it on a
testnet. A small server on your computer, the runner, holds the keys and does the signing.

## Features

- **43 blocks**: transfers, swaps, approvals, schedules, balance triggers, loops, branches, lists of
  wallets and tokens, Telegram messages and more ([all blocks](docs/NODES.md)).
- **Eight templates**, such as Weekly DCA, Split Income, Safe Buy with Check and Sell All Holdings.
- **Four modes**: simulation, local fork, testnet and mainnet (off until you turn it on in
  Settings). The same script runs in each.
- **You see what you sign.** Every transaction is simulated first, and a dialog lists the wallet,
  recipient, amount, network and highest fee. Approving signs exactly that.
- **Keys never leave the runner.** They are encrypted on disk with your password, and mainnet has a
  vault of its own.
- **Runs while you are away**, if you allow it: a schedule gets a budget, allowed recipients and an
  expiry, and anything outside them is refused.
- **Spending limits and a kill switch** that stops every run at once.
- **Token Safety Check**: tries to buy and sell a token on a throwaway fork before you do.
- **Tokens on Solana**: create them, launch them on pump.fun or Meteora, sell in batches and send
  bundles, on forks and Devnet.

## Networks

| Network   | Local fork | Testnet                 | Mainnet | Swaps through              |
| --------- | ---------- | ----------------------- | ------- | -------------------------- |
| Base      | yes        | Base Sepolia            | yes     | Uniswap V3                 |
| Arbitrum  | yes        | Arbitrum Sepolia        | yes     | Uniswap V3                 |
| Optimism  | yes        | OP Sepolia              | yes     | Uniswap V3                 |
| Polygon   | yes        | Amoy (transfers only)   | yes     | Uniswap V3                 |
| BNB Chain | yes        | BNB Testnet             | yes     | PancakeSwap V3             |
| Ethereum  | no         | Sepolia                 | yes     | Uniswap V3                 |
| Solana    | yes        | Devnet (transfers only) | yes     | Jupiter, pump.fun, Meteora |

## Quick start

You need [Node 26](https://nodejs.org/en/download) and [pnpm 12](https://pnpm.io/installation).

```sh
git clone https://github.com/tradeytrade/hilo.git
cd hilo
pnpm install
pnpm start
```

The editor opens in your browser, already signed in. Simulating needs nothing else: follow
[Your first script in 5 minutes](docs/TUTORIAL.md).

To run scripts on local copies of real networks, install [Foundry](https://getfoundry.sh) and add a flag:

| Command                          | Also starts                                                          |
| -------------------------------- | -------------------------------------------------------------------- |
| `pnpm start --fork plain`        | An empty local chain. No internet needed                             |
| `pnpm start --fork`              | A fork of Base                                                       |
| `pnpm start --fork arbitrum,bnb` | One or several of `base`, `arbitrum`, `optimism`, `polygon`, `bnb`   |
| `pnpm start --solana`            | A fork of Solana mainnet ([needs Surfpool](docs/SETUP.md#surfpool))  |
| `pnpm start --solana plain`      | An empty, offline Solana chain                                       |
| `pnpm start --no-open`           | Nothing more: it prints the sign-in link and does not open a browser |

Ctrl+C stops exactly what it started. [Setup](docs/SETUP.md) explains faster RPCs, the Jupiter key and
Telegram.

## How it works

```mermaid
flowchart LR
  subgraph computer [Your computer]
    editor["Editor<br>(React, in the browser)"]
    runner["Runner<br>(Node, 127.0.0.1 only)"]
    vault[("Encrypted<br>vaults")]
    db[("Runs and<br>history")]
    forks["Local forks<br>(anvil, Surfpool)"]
    editor -- "scripts, approvals" --> runner
    runner -- "events, dialogs" --> editor
    runner --- vault
    runner --- db
    runner --> forks
  end
  runner --> testnets["Testnets"]
  runner -. "off by default" .-> mainnets["Mainnets"]
```

The editor never sees a key. Every on-chain write goes through one pipeline in the runner: check,
simulate, ask you, sign, send and wait for the receipt. More in
[Architecture](docs/ARCHITECTURE.md).

## Docs

|                                               |                                           |
| --------------------------------------------- | ----------------------------------------- |
| [First script in 5 minutes](docs/TUTORIAL.md) | Build, simulate and run a transfer        |
| [Setup](docs/SETUP.md)                        | RPCs, Jupiter, Telegram and local chains  |
| [Blocks](docs/NODES.md)                       | What every block does                     |
| [Security](docs/SECURITY.md)                  | What Hilo protects against, and what not  |
| [All docs](docs/README.md)                    | Architecture, Solana, decisions, the plan |
| [Changelog](CHANGELOG.md)                     | What has changed                          |

## Contributing

Bug reports and ideas are welcome: see [CONTRIBUTING](CONTRIBUTING.md). Report a security problem
[privately](SECURITY.md), never in a public issue.

## License

[MIT](LICENSE). Network logos and names belong to their owners and are not covered by it: see
[third-party notices](THIRD_PARTY_NOTICES.md).
