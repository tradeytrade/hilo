# Milestone 8: sending on mainnet

- Date: 2026-12-27
- Scope: only how a transaction is sent on mainnet, as if the lock in the code were already gone. Not
  auto-signing (Part C), which gets its own review.
- Two parts: the whole path on a local fork of every mainnet, and a short review by an AI agent that had not
  seen the reasoning behind the code. It is not an audit by an outside party.

## The path on forks

`mainnet-path.int.test.ts` runs on forks of **Ethereum, Base, Arbitrum, Optimism, Polygon and BNB Chain**, and
`mainnet-solana.int.test.ts` on a fork of **Solana**. They use the real network keys and chain IDs, the mainnet
vault and its limits. Every wallet comes from a random seed that is thrown away with the test, and everything
is sent to `127.0.0.1`. On each EVM network:

- a transfer of the network's coin: one click below the limit; above it the mainnet password, and neither no
  password nor the development vault's will do;
- a buy and a sale on the network's exchange, with its exact approval; a token transfer; an approval; an
  unlimited approval refused;
- the presets: Careful asks, Normal asks later, No limits never asks;
- a transaction that would fail is never shown, signed or sent;
- a crash **before sending**, **while it waits** and **after it landed**, for a transfer and for a swap: resuming
  finishes the same transaction, signs nothing again and asks nothing again.

On Solana: the same for transfers, a Jupiter swap in both directions, the limits, a failing transaction, and a
crash before sending and after it landed.

**Found by these tests, and fixed:** one failed answer from the RPC while Hilo waited for a transaction ended
the run, although the transaction could still land. Hilo now keeps waiting for up to a minute without an
answer. The money was never at risk (nothing was signed twice), but the run stopped for no good reason.

## The review

Verdict: safe to unlock after fixing findings 1 to 3. All but one of the nine were fixed before unlocking, each
with a test where one was possible.

| #   | Severity | Finding                                                                                                                                                                                        | Response                                                                                                                                                                                                                                                                                                            |
| --- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Blocker  | An unclear answer to a send ("upstream timed out", "internal error") counted as a refusal. If the provider had passed the bytes on, running the step again could send a **second** transaction | **Fixed.** Only answers that prove a node turned the bytes down count as a refusal. After any other, "nonce too low" included, Hilo keeps the transaction, sends the same bytes again and looks for its receipt. If the network takes nothing for a minute, the run ends, says why, and says the outcome is unknown |
| 2   | High     | A swap could go through a poor pool when the quote of a better one failed. The minimum received came from that poor quote                                                                      | **Fixed.** Every fee tier must answer, or there is no quote. An "internal error" of the RPC is no longer read as "no such pool"                                                                                                                                                                                     |
| 3   | High     | A swap that landed was reported as failed when the RPC could not read the balance after it. Someone could then buy twice                                                                       | **Fixed.** Hilo asks again for up to a minute. After that, the error says that the swap landed, and a batch stops                                                                                                                                                                                                   |
| 4   | Medium   | After the kill switch, a sped-up transaction that got no answer is still sent again                                                                                                            | **Kept, on purpose** (`docs/SECURITY.md` §3.5): the switch stops new signatures. Bytes already signed may be in a mempool, and giving up on them would block the wallet's next transactions. Runs do stop                                                                                                           |
| 5   | Medium   | Cancel used a fixed 21,000 gas, too little on Arbitrum, where data is paid in gas                                                                                                              | **Fixed.** It asks the network. Not proven on a fork (see below)                                                                                                                                                                                                                                                    |
| 6   | Medium   | With mainnet off, one mainnet transaction made the whole history unreadable                                                                                                                    | **Fixed**                                                                                                                                                                                                                                                                                                           |
| 7   | Minor    | "Replaced by another transaction" was decided after three seconds, too soon for a provider that lists receipts late                                                                            | **Fixed.** At least 30 seconds on mainnet                                                                                                                                                                                                                                                                           |
| 8   | Minor    | "You get at least" is not certain for a token that keeps a fee on every transfer                                                                                                               | **Fixed.** The line says so, except for the network's coin and its known stablecoin                                                                                                                                                                                                                                 |
| 9   | Minor    | The minimum inside Jupiter's swap was not compared with the one Hilo asked for                                                                                                                 | **Fixed.** A lower one is refused                                                                                                                                                                                                                                                                                   |

Checked and found right: the two vaults never sign for each other's networks; the approval covers every signed
field; limits are checked again before signing, and changing them needs the mainnet password; turning mainnet
off stops an approval given before; public RPCs are refused for sending; a protected RPC never falls back to
the public mempool; schedules are refused on mainnet; no key, password or RPC address in errors or logs.

## What forks cannot prove

These need a real transaction, which Hilo's developers never send:

1. **Landing in a real network.** A fork puts every transaction in a block at once. Real fees, a full mempool,
   being outbid, and a chain that reorganizes are not there. Speed up and Cancel are tested only locally.
2. **Your RPC provider.** Its limits, its delays, nodes that disagree with each other, and its own rules for
   accepting a transaction. Protected RPCs (Flashbots Protect, MEV Guard, Jito) were never sent anything.
3. **Prices that move, and people who trade against you.** A fork's pools stand still and nobody front-runs. The
   minimum received is enforced by the exchange's contract, which the forks do test.
4. **The data fee of Base and Optimism.** Hilo reads it from the network's own contract and adds it to the most
   you can pay, but a local fork does not charge it. The same goes for Arbitrum, where data is paid in gas.
5. **Solana's real blockhashes and priority fees.** The fork gives blockhashes of its own, so the tests replace
   the rule that refuses them on mainnet (the rule itself has unit tests). How fast a transaction lands
   depends on real validators.
6. **Every Jupiter route.** On mainnet Hilo accepts any of Jupiter's venues. The fork can only use those whose
   prices live in on-chain accounts.
7. **Tokens with their own rules,** such as transfer taxes, pauses or blocked addresses, beyond those tested.
8. **The app you hold in your hands, with your settings.** That is what the first tiny transfer is for.
