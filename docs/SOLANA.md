# Solana in Hilo

For someone who knows the EVM side of Hilo. What is different, why, and where the code is. The
decisions behind it are in [ADR-0022](adr/0022-solana-chain-family.md) and, for tokens, launchpads and
bundles, [ADR-0023](adr/0023-token-launch-and-batches.md).

## Try it

```sh
pnpm start --solana     # Surfpool, a local fork of Solana mainnet, plus the runner and the editor
pnpm demo:solana        # the same actions from a script, with a crash in the middle
pnpm demo:launch        # create, launch, graduate, sell in a batch, and send bundles
```

In the editor, create a Solana wallet (Wallets tab, **New Solana wallet**), add play SOL on the
fork, then open the **Weekly DCA on Solana** template or pick a Solana network in the top bar. The
README says how to install Surfpool.

| Network          | Mode    | Transfers | Swaps                                  |
| ---------------- | ------- | --------- | -------------------------------------- |
| Surfpool fork    | Fork    | yes       | yes, over a copy of mainnet's pools    |
| Solana Devnet    | Testnet | yes       | no: Jupiter only knows mainnet's pools |
| Solana (mainnet) | Mainnet | yes       | yes                                    |

## What is different

### Wallets

The same backup words give both families: EVM wallets on `m/44'/60'/0'/0/i`, Solana wallets on
`m/44'/501'/i'/0'`, the path Phantom and Solflare use. They are separate wallets with separate
addresses. Solana addresses are base58, and **upper and lower case matter**, so Hilo never changes
their case or compares them without it.

Code: `apps/runner/src/keystore/` (`solana-derivation.ts`, `sign-solana.ts`).

### Accounts and rent

On an EVM chain a token contract stores who owns what. On Solana, each wallet has one **token
account** per token, at an address derived from the wallet, the token and its program. You never
deal with it: you give Hilo the wallet's address.

An account needs a deposit to exist, called **rent**. The first time someone receives a token, the
sender usually opens the account and leaves that deposit (a small
amount that differs between networks, so Hilo reads it from the chain). The confirmation shows it as
**Account rent**, and it counts toward your SOL limit.

Sending to a token account, a token or a program instead of a wallet usually loses the funds, so
Hilo refuses it.

Code: `SolanaActions.transfer` in `apps/runner/src/runs/solana-onchain.ts`.

### Two token programs

Most tokens use the original Token program. Newer ones may use **Token-2022**, which can charge a
fee on every transfer: Hilo shows the fee and what really arrives. Tokens that run their own code on
each transfer (a _transfer hook_) are refused for now.

### Fees

A small fixed fee per signature, plus an optional **priority fee** to be included sooner. Hilo
measures the computing a transaction needs by simulating it, adds 20 %, and offers the 75th
percentile of what others recently paid for the same accounts, never more than 0.005 SOL.

### No nonce: transactions expire

An EVM transaction has a nonce and can wait for hours. A Solana transaction instead carries a recent
**blockhash**, and after about a minute it can never be included. So:

- **Nothing gets stuck.** The worst case is **Expired**: nothing left the wallet, run it again.
- **Speed up** sends the same signed transaction again. Hilo never signs a second one with a higher
  fee while the first is still valid, because both could be included.
- **Cancel** stops sending it and waits for it to expire. If it already got through, it counts.
- **Resuming after a crash** looks up the saved signature. Only once that transaction has expired may
  the step sign a new one.

You approve the transaction without its blockhash, since a dialog can stay open longer than one
lasts. Hilo adds a fresh one, simulates again, and only then signs.

Code: `apps/runner/src/tx/solana-pipeline.ts` and `solana-message.ts`.

### Confirmations

Solana has levels instead of block counts. A step that asks for 1 confirmation waits for
**confirmed** (a second or so); asking for more waits for **finalized** (about 13 seconds).

### Simulation shows the real changes

Solana simulates a transaction exactly and reports the balances afterwards. Hilo compares them with
what the step said it would do: if more leaves the wallet, or less arrives, than declared, nothing is
signed. The confirmation's **Leaves your wallet** and **Arrives in your wallet** come from there.

### Swaps need no approval

There is no `approve` on Solana for this, so a swap is one transaction and nothing stays allowed
afterwards. Hilo asks [Jupiter](https://jup.ag) for a route, but builds, checks, signs and sends the
transaction itself. SOL is wrapped and unwrapped inside the swap. If the wallet already held wrapped
SOL, the swap unwraps that too, and the confirmation says so.

Code: `packages/chain/src/solana/jupiter.ts`.

## Tokens and launchpads

**Create Token** makes a token in one transaction: its account, name, image and supply, or a launch.

| Provider      | What you get                                                            | Where        |
| ------------- | ----------------------------------------------------------------------- | ------------ |
| No launchpad  | The whole supply in your wallet. You choose decimals and authorities    | Fork, devnet |
| pump.fun      | A sale on a bonding curve, then PumpSwap. The program fixes the rest    | Fork \*      |
| Meteora (DBC) | A sale on a curve from a configuration, yours or one Hilo makes for you | Fork \*      |

\* Tested on the fork only. Their programs also exist on devnet, in older versions that may refuse
what Hilo builds; the simulation then says so before you are asked anything.

- **Authorities** are the powers to make more of a token (mint), freeze holders (freeze) and change its
  name (metadata). **Revoke Authority** gives them up for good.
- **First buy** buys for the creator in the same transaction, before anyone else can.
- **Images stay on this computer.** The runner stores them and serves them on its local address, so
  only you can see them. For anyone else to, paste a Metadata URI you host yourself.
- A new token's key is made for that one signature, kept in memory and wiped. The token's
  authorities belong to your wallet, so nothing is lost with it.

**Buy Token and Sell Token find the market.** On its curve, a token trades with the launchpad; once
graduated, through Jupiter, or PumpSwap directly if Jupiter does not know it. The confirmation's
**Route** says which. Between the two it is _graduating_ and cannot trade: **Graduate Token** finishes
the move, which anyone may do.

Code: `apps/runner/src/tokens/`, `packages/chain/src/solana/` (`pump.ts`, `dbc.ts`).

## Several at once

- **Token Holdings** lists what a wallet holds. **Sell Batch** sells a list: one confirmation shows every
  sale, each is its own transaction, and a failure does not stop the others unless you say so.
- **Bundle** sends up to 5 transactions, from one or several of your wallets, that land in the same block
  or not at all. Connect the blocks to its **Transactions** output. They run once to collect their
  transactions, you approve all of them together, and once the bundle landed the blocks get their
  results.

A Bundle pays a **tip** to Jito, the service that takes bundles, from the wallet of the last transaction
and only if it lands. If no block takes it, it expires in about a minute and is signed again, up to
**Tries** times.

What a Bundle cannot do:

- Use the result of a block inside it before it lands. Use it after **Completed**.
- Spend what another of its transactions brings: each must also work on its own right now.
- Run on devnet, which Jito does not serve, or from a schedule, since nobody is there to approve.

**What the fork proves.** Surfpool answers Jito's calls itself, so all-or-nothing, the order and every
failure are tested for real. How large a tip must be, and how often bundles land, only mainnet can
show.

Code: `apps/runner/src/tx/solana-pipeline.ts` (`sendBundle`), `solana-bundles.ts`.

## Limits and schedules

- **Spending limits** are per network and token, like on EVM. SOL starts at 1 per transaction and 5
  per 24 hours. Other tokens ask for your password until you set a limit.
- **Schedule grants** have a budget per token. Network fees and rent count toward the SOL **total**,
  not its amount per transaction, so leave some room in it.
- A grant that may swap covers Jupiter, the launchpads and PumpSwap, and only while the simulated changes match: tokens
  without a budget cannot leave, and what was bought must arrive in the same wallet. If that wallet
  holds wrapped SOL, unwrap it first, or a scheduled swap is refused for lack of a budget for it.
- A transaction that expires still counts toward the grant's budget.

Code: `apps/runner/src/schedules/solana-grant-check.ts`.

## Good to know

- **Privacy.** Asking Jupiter for a swap sends it the wallet's address, the tokens and the amount,
  even on the fork. Asking for a price does not send your address.
- **The fork gets old.** Surfpool copies each account the first time it is used, while Jupiter quotes
  from live mainnet. If prices have moved since, a swap can miss its minimum and be refused. Restart
  Surfpool for a fresh copy.
- **The fork uses fewer exchanges** (Whirlpool, Raydium and Meteora DLMM): those whose prices live in
  accounts that can be copied.
- **Rate limits.** Solana's public RPCs limit each method: only 10 token listings per 10 seconds,
  for example, refused ones included. Hilo stays under each method's limit (8 requests a second to a
  provider URL, `HILO_SOLANA_RPS` to change it), shares identical reads,
  reads many accounts in one request, and after a refusal (429) waits and tries again. The Wallets
  panel says when a network runs on a public endpoint and which setting to add:
  `SOLANA_DEVNET_RPC_URL` for devnet, `SOLANA_MAINNET_RPC_URL` for what the fork reads (only read
  from). Without a key, Jupiter allows 30 requests a minute; `JUPITER_API_KEY` doubles that.
- **Prices are read on chain** where possible (ADR-0026): Pyth's feeds for SOL, ETH, USDC and USDT,
  the bonding curve of a launchpad token, and the pool of one that graduated. Jupiter's price API
  is the fallback, on the fork only, since its prices are mainnet's. The Token Price block's Source
  output and the console say which was used ("Pyth", "bonding curve", "pool", "Jupiter").
  A price that cannot be read for now (limits, a slow network) is retried by the block, and the
  console says why; a token nobody prices stops with a message instead.
- **A fork transaction cannot be replayed on mainnet**, although your addresses are the same there:
  the fork's blockhashes are recognizably fake, and the keystore refuses to sign any other kind for
  it.
