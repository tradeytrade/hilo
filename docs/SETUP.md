# Setup

**Nothing here is needed to simulate scripts.** Local forks and testnets also work without any account, through
public endpoints. Your own (free) keys make them faster and more reliable.

| You want                         | You need                                                          |
| -------------------------------- | ----------------------------------------------------------------- |
| To simulate                      | Nothing                                                           |
| Local forks of Ethereum networks | [Foundry](#foundry); an [RPC](#evm-rpcs) of your own helps        |
| Local fork of Solana             | [Surfpool](#surfpool); a [Helius](#helius-solana) URL helps a lot |
| Many Solana swaps                | A [Jupiter](#jupiter) key helps                                   |
| Messages on your phone           | A [Telegram](#telegram) bot                                       |

## The .env file

Settings live in a file named `.env` in the project's folder:

```sh
cp .env.example .env
```

Fill in only what you use and restart Hilo. Git ignores this file. **It holds your API keys, so never share it
or commit it, and never put a recovery phrase or private key in it.** [`.env.example`](../.env.example)
describes every setting.

## Foundry

Foundry's `anvil` runs the local Ethereum chains. Follow the
[official instructions](https://getfoundry.sh/introduction/installation): on macOS, Linux, Git Bash or WSL,

```sh
curl -L https://foundry.paradigm.xyz | bash
foundryup
```

(open a new terminal between the two). Hilo is tested with version 1.10.1. It looks on your PATH and in
`~/.foundry/bin`; set `ANVIL_PATH` if yours is somewhere else.

## Surfpool

Surfpool runs the local Solana chain. Hilo uses version **1.10.0**:

1. Download `surfpool-<platform>.tar.gz` from
   [its release page](https://github.com/solana-foundation/surfpool/releases/tag/v1.10.0).
2. Compare its SHA-256 with the one shown on that page.
3. Extract it into `~/.surfpool/1.10.0/`, or set `SURFPOOL_PATH`.

On Windows it needs OpenSSL 3, which Git for Windows includes. Hilo finds it there.

## EVM RPCs

An RPC is the server Hilo reads a network through. A local fork copies its state from one. The public ones are
used by default and limit how much you can ask.

For a faster one, create a free account at a provider, for example [Alchemy](https://www.alchemy.com): create an
app, choose the networks, and copy each **HTTPS** URL from the app's **Endpoints** tab. Then in `.env`:

```sh
BASE_RPC_URL=https://…
ARBITRUM_RPC_URL=https://…
OPTIMISM_RPC_URL=https://…
POLYGON_RPC_URL=https://…
BNB_RPC_URL=https://…
ETHEREUM_RPC_URL=https://…
```

Leave the ones you do not use empty. These are **mainnet** URLs: forks only read from them.

## Helius (Solana)

Solana's public endpoints are slow and strict, and a fork reads a lot, so this one is worth it.

1. Create a free account at [dashboard.helius.dev](https://dashboard.helius.dev/signup).
2. Copy your mainnet and your devnet RPC URL from the dashboard. Each one contains your key.
3. In `.env`:

```sh
SOLANA_MAINNET_RPC_URL=https://…
SOLANA_DEVNET_RPC_URL=https://…
```

The free plan allows 10 requests a second (in December 2026), and Hilo stays under it by sending at most 8. On a
paid plan, raise that with `HILO_SOLANA_RPS`.

## Jupiter

Jupiter finds the route for Solana swaps. It works without a key, at 30 requests a minute. A free key doubles
that:

1. Sign in at the [Jupiter portal](https://developers.jup.ag/portal) and create a key.
2. In `.env`: `JUPITER_API_KEY=…`

## Telegram

The **Notify** block and Hilo's own alerts (a failed or missed schedule, the kill switch) go to Telegram.

1. In Telegram, open a chat with [@BotFather](https://t.me/BotFather), send `/newbot` and answer its questions.
   It gives you a token.
2. Open a chat with your new bot and send it any message.
3. Open `https://api.telegram.org/bot<token>/getUpdates` in your browser, with your token in place of
   `<token>`. Your chat ID is the number after `"chat":{"id":`.
4. In `.env`:

```sh
TELEGRAM_BOT_TOKEN=…
TELEGRAM_CHAT_ID=…
```

Anyone with the token can control the bot. If it leaks, send `/revoke` to BotFather.

## Testnets

Testnets work without any setup. You need free test coins from a faucet: search for the network's name and
"faucet", and use one that the network's own docs link to. Send the coins to a wallet of your development vault.

## Mainnet

Mainnet moves real money, and Hilo is experimental: you use it at your own risk, without warranty.

1. **Set your own RPC** in `.env` for each network you want to send on (`BASE_RPC_URL`, `ETHEREUM_RPC_URL`,
   `SOLANA_MAINNET_RPC_URL`…) and restart Hilo. Public RPCs are used for reading only.
2. **Turn on mainnet** in Settings (the gear at the top right).
3. **Create your mainnet vault** in Wallets → Mainnet. It has its own password and its own 24 words: write
   them on paper. Choose its limits: Careful, Normal or No limits. You can change them later in Settings.
4. **Start small.** Create two wallets, send a tiny amount to the first from an exchange or another wallet, and
   run a Transfer block from one to the other before anything else.

Optional: an RPC that keeps your transactions out of the public mempool until they land, for Ethereum, BNB
Chain, Polygon and Solana. See `*_PROTECT_RPC_URL` in `.env.example`.

## Something does not work

- **A note in Wallets says a public endpoint is used:** add your own URL, above, and restart.
- **"anvil" or "surfpool" is not found:** check the folder, or set `ANVIL_PATH` or `SURFPOOL_PATH`.
- **The sign-in link does not open the editor:** each link works once. The terminal shows a new one.
- **The port is taken:** another Hilo is probably still open. Change `HILO_RUNNER_PORT` if it is something else.
