# Your first script in 5 minutes

You will build a script that moves money from one wallet to another, simulate it, and then run it on a chain
that exists only on your computer. No real money is involved at any point.

## 1. Start Hilo

With [Node 26](https://nodejs.org/en/download) and [pnpm 12](https://pnpm.io/installation) installed:

```sh
pnpm install
pnpm start --fork plain
```

`--fork plain` also starts an empty local chain, and needs [Foundry](SETUP.md#foundry). If you do not have it,
use `pnpm start` and stop after step 3.

The editor opens in your browser, already signed in.

## 2. Build it

Drag three blocks from the left onto the canvas: **On Run**, **Transfer** and **Notify**. You can also press
Space on the canvas and type a name.

1. Drag from **Out** on _On Run_ to **In** on _Transfer_, and from **Out** on _Transfer_ to **In** on _Notify_.
   White wires set the order.
2. In _Transfer_, choose **From** Main and **To** Savings, and type an **Amount** of `0.25`.
3. In _Notify_, type a message, such as `Savings paid.`

![Three connected blocks: On Run, Transfer and Notify](assets/tutorial-1-build.png)

A block that is missing something shows a red mark: hover over it to see what.

## 3. Simulate it

Make sure **Simulation** is selected at the top and press **Simulate**. The wires light up as each block runs,
and the console says what happened. Open **Wallets** on the right: Savings now has 1.25 ETH of play money.

![The finished simulation, with the console and the new balances](assets/tutorial-2-simulate.png)

A simulation signs nothing and sends nothing. Its wallets are made up, so never send anything to them.

## 4. Create a vault and two wallets

To run a script for real, even on a local chain, you need wallets of your own. In the **Wallets** tab:

1. Choose a password of at least 12 characters and press **Create vault**. It cannot be recovered.
2. Write down the 24 recovery words, press **I wrote them down**, and type the ones Hilo asks for.
3. Create two wallets, `Main` and `Savings`.
4. Press **Add 10 ETH (fork)** on Main. It is play money that exists only on your local chain.

This is the _development_ vault, for local forks and testnets. Do not put real money in its wallets.

## 5. Run it

1. Select **Fork** at the top.
2. In _Transfer_, choose Main and Savings again: these are your own wallets now, not the simulated ones.
3. Press **Run on Base fork**.

Hilo simulates the transaction, and then shows exactly what it is about to sign:

![The confirmation dialog, with sender, recipient, amount, network and fee](assets/tutorial-3-confirm.png)

Read every line and press **Approve and send**. The console says when it is confirmed, and Savings has
0.25 ETH.

## What next

- Open the menu next to the logo and try a template, such as **Weekly DCA**.
- Replace _On Run_ with **Schedule** to run a script every week. You give it a budget and an expiry first.
- `pnpm start --fork` uses a copy of Base with its real tokens and pools, so swaps work too.
- [Setup](SETUP.md) explains testnets, faster RPCs and Telegram messages.
