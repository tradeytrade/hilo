# Hilo — Node Reference

> **Generated** by `pnpm docs:nodes` from the node registry (`@hilo/nodes`). Do not edit by hand: change the node definition instead. `pnpm check` fails if this file is out of date.

Inputs take a wire or a value typed into the block. Settings are edited in the inspector.

## Pin types

| Type            | Carries                                                  |
| --------------- | -------------------------------------------------------- |
| `exec`          | Execution order (no value)                               |
| `wallet`        | A wallet reference (never key material)                  |
| `amount`        | Exact token amount (bigint + decimals + token)           |
| `number`        | Counts, indices, percentages, seconds                    |
| `address`       | An EVM or Solana address                                 |
| `chain`         | A network                                                |
| `token`         | A token (contract address or native coin)                |
| `boolean`       | True or false                                            |
| `string`        | Text                                                     |
| `txHash`        | A transaction hash (renders as an explorer link)         |
| `list<wallet>`  | Several wallets of one family                            |
| `list<token>`   | Several tokens of one family                             |
| `list<amount>`  | Several token amounts                                    |
| `list<address>` | Several addresses (a list of wallets or tokens fits too) |
| `list<number>`  | Several numbers                                          |
| `list<string>`  | Several texts                                            |

## Triggers

Decide when a script starts.

### On Run

`trigger.onRun`

Starts the script when you press Run or Simulate.

| Output | Type   | Notes |
| ------ | ------ | ----- |
| Exec   | `exec` |       |

**Side effects:** none.

**Example:** Connect it to the first block of a script you start by hand.

### Schedule

`trigger.schedule`

Starts the script at fixed times, given as a five-part cron schedule.

| Output | Type   | Notes |
| ------ | ------ | ----- |
| Exec   | `exec` |       |

| Setting    | Value  | Default       |
| ---------- | ------ | ------------- |
| `cron`     | string | `"0 9 * * 1"` |
| `timezone` | string | `"UTC"`       |

**Side effects:** none.

**Example:** Every Monday at 09:00: `0 9 * * 1`.

### On Balance Change

`trigger.onBalanceChange`

Starts the script when a wallet's balance changes. The runner checks it periodically.

| Input  | Type     | Notes    |
| ------ | -------- | -------- |
| Wallet | `wallet` |          |
| Token  | `token`  | optional |

| Output      | Type     | Notes |
| ----------- | -------- | ----- |
| Exec        | `exec`   |       |
| New balance | `amount` |       |

| Setting       | Value               | Default |
| ------------- | ------------------- | ------- |
| `pollSeconds` | integer, 5 to 86400 | `60`    |

**Side effects:** reads the network or your wallets.

**Example:** Move incoming ETH to savings as soon as it arrives.

## Flow control

Order, branch, loop and wait.

### Sequence

`flow.sequence`

Runs several chains one after another, each to its end.

| Input | Type   | Notes |
| ----- | ------ | ----- |
| Exec  | `exec` |       |

| Output | Type   | Notes |
| ------ | ------ | ----- |
| Then 1 | `exec` |       |
| Then 2 | `exec` |       |

| Setting   | Value            | Default |
| --------- | ---------------- | ------- |
| `outputs` | integer, 2 to 10 | `2`     |

**Side effects:** none.

**Example:** Buy a token in the first chain, then send a notification in the second.

### Branch

`flow.branch`

Continues through Then when the condition is true, otherwise through Else.

| Input     | Type      | Notes |
| --------- | --------- | ----- |
| Exec      | `exec`    |       |
| Condition | `boolean` |       |

| Output | Type   | Notes |
| ------ | ------ | ----- |
| Then   | `exec` |       |
| Else   | `exec` |       |

**Side effects:** none.

**Example:** Only buy when Compare says the balance is above 10 USDC.

### Repeat N

`flow.repeat`

Runs the Each chain a number of times, then Completed. Index counts from 0; after Completed it is the number of repetitions.

| Input | Type     | Notes       |
| ----- | -------- | ----------- |
| Exec  | `exec`   |             |
| Times | `number` | default `1` |

| Output    | Type     | Notes |
| --------- | -------- | ----- |
| Each      | `exec`   |       |
| Completed | `exec`   |       |
| Index     | `number` |       |

**Side effects:** none.

**Example:** Split one purchase into 4 smaller ones.

### For Each

`flow.forEach`

Runs the Each chain once per item of a list, then Completed. Items run one by one, or several at once; each parallel item keeps its own values.

| Input | Type           | Notes |
| ----- | -------------- | ----- |
| Exec  | `exec`         |       |
| List  | `list<wallet>` |       |

| Output    | Type     | Notes    |
| --------- | -------- | -------- |
| Each      | `exec`   |          |
| Item      | `wallet` | optional |
| Index     | `number` |          |
| Completed | `exec`   |          |
| Succeeded | `number` | optional |
| Failed    | `number` | optional |

| Setting     | Value                                                      | Default        |
| ----------- | ---------------------------------------------------------- | -------------- |
| `type`      | `wallet`, `token`, `amount`, `address`, `number`, `string` | `"wallet"`     |
| `run`       | `one by one`, `in parallel`                                | `"one by one"` |
| `atOnce`    | integer, 2 to 10                                           | `3`            |
| `onFailure` | `stop`, `continue`                                         | `"stop"`       |

**Side effects:** none.

**Example:** Send a payment to every address of a list, and go on if one fails.

### For Each Wallet

`flow.forEachWallet`

Runs the Each chain once per wallet, then Completed. With no wallets selected it uses all of them.

| Input | Type   | Notes |
| ----- | ------ | ----- |
| Exec  | `exec` |       |

| Output    | Type     | Notes    |
| --------- | -------- | -------- |
| Each      | `exec`   |          |
| Completed | `exec`   |          |
| Wallet    | `wallet` | optional |
| Index     | `number` |          |

| Setting     | Value | Default |
| ----------- | ----- | ------- |
| `walletIds` | array | `[]`    |

**Side effects:** reads the network or your wallets.

**Example:** Sweep the balance of every wallet to savings.

### Delay

`flow.delay`

Waits before continuing, for at most 7 days. Stopping the run ends the wait.

| Input   | Type     | Notes        |
| ------- | -------- | ------------ |
| Exec    | `exec`   |              |
| Seconds | `number` | default `30` |

| Output | Type   | Notes |
| ------ | ------ | ----- |
| Exec   | `exec` |       |

**Side effects:** none.

**Example:** Wait 30 seconds between purchases.

### Stop

`flow.stop`

Ends the whole run, as a success or as a failure.

| Input  | Type     | Notes                              |
| ------ | -------- | ---------------------------------- |
| Exec   | `exec`   |                                    |
| Reason | `string` | default `"Stopped by the script."` |

| Setting   | Value                 | Default       |
| --------- | --------------------- | ------------- |
| `outcome` | `succeeded`, `failed` | `"succeeded"` |

**Side effects:** none.

**Example:** End the run as failed when a token does not pass the safety check.

### Reroute

`core.reroute`

A point that bends a wire. It passes its input on unchanged.

| Input | Type   | Notes |
| ----- | ------ | ----- |
| In    | `exec` |       |

| Output | Type   | Notes |
| ------ | ------ | ----- |
| Out    | `exec` |       |

| Setting | Value                                                                                                                                                                                            | Default  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- |
| `type`  | `exec`, `wallet`, `amount`, `number`, `address`, `chain`, `token`, `boolean`, `string`, `txHash`, `list<wallet>`, `list<token>`, `list<amount>`, `list<address>`, `list<number>`, `list<string>` | `"exec"` |

**Side effects:** none.

**Example:** Route a long wire around other blocks.

## Wallets

Create, select and inspect wallets.

### Create Wallet

`wallet.create`

Derives the next wallet of a family (EVM or Solana) from the seed phrase and gives it a label. Every run creates another one; to use the same wallet again, pick it in the block that needs it.

| Input | Type     | Notes                  |
| ----- | -------- | ---------------------- |
| Exec  | `exec`   |                        |
| Label | `string` | default `"New wallet"` |

| Output | Type     | Notes |
| ------ | -------- | ----- |
| Exec   | `exec`   |       |
| Wallet | `wallet` |       |

| Setting  | Value           | Default |
| -------- | --------------- | ------- |
| `family` | `evm`, `solana` | `"evm"` |

**Side effects:** changes something outside the script.

**Example:** Create a fresh Solana wallet labeled Savings and send SOL to it.

### Remove Wallet

`wallet.remove`

Removes a wallet from Hilo if it holds nothing on any testnet or mainnet of its family, and no pending transaction, schedule or last-wallet rule keeps it. Nothing is destroyed: the seed still derives it, and Wallets › Removed wallets brings it back. Removed says whether it went, Reason says why or why not. In simulation it is removed from that simulation only.

| Input  | Type     | Notes |
| ------ | -------- | ----- |
| Exec   | `exec`   |       |
| Wallet | `wallet` |       |

| Output  | Type      | Notes |
| ------- | --------- | ----- |
| Exec    | `exec`    |       |
| Removed | `boolean` |       |
| Reason  | `string`  |       |

**Side effects:** changes something outside the script.

**Example:** With For Each Wallet, remove every wallet that is empty.

### Wallet

`wallet.select`

One of your wallets.

| Output | Type     | Notes |
| ------ | -------- | ----- |
| Wallet | `wallet` |       |

| Setting    | Value  | Default  |
| ---------- | ------ | -------- |
| `walletId` | string | required |

**Side effects:** reads the network or your wallets.

**Example:** Connect it to From in a Transfer.

### Get Balance

`wallet.getBalance`

Reads the current balance of a wallet or address. Without a token it reads the network's native coin.

| Input   | Type                  | Notes    |
| ------- | --------------------- | -------- |
| Wallet  | `wallet` or `address` |          |
| Token   | `token`               | optional |
| Network | `chain`               | optional |

| Output  | Type     | Notes |
| ------- | -------- | ----- |
| Balance | `amount` |       |

**Side effects:** reads the network or your wallets.

**Example:** Compare the USDC balance with 10 USDC before buying.

## Actions

Transfers and swaps that move funds.

### Transfer

`action.transfer`

Sends the native coin or an ERC-20 token from one wallet to another.

| Input   | Type                  | Notes    |
| ------- | --------------------- | -------- |
| Exec    | `exec`                |          |
| From    | `wallet`              |          |
| To      | `wallet` or `address` |          |
| Amount  | `amount`              |          |
| Network | `chain`               | optional |

| Output  | Type     | Notes |
| ------- | -------- | ----- |
| Exec    | `exec`   |       |
| Tx hash | `txHash` |       |

| Setting                | Value            | Default |
| ---------------------- | ---------------- | ------- |
| `waitForConfirmations` | integer, 0 to 20 | `1`     |

**Side effects:** sends transactions.

**Example:** Send 0.01 ETH from Main to Savings.

### Buy Token

`action.buyToken`

Spends an exact amount to buy a token on a DEX. Approves only that amount.

| Input           | Type     | Notes    |
| --------------- | -------- | -------- |
| Exec            | `exec`   |          |
| From wallet     | `wallet` |          |
| Token           | `token`  |          |
| Amount to spend | `amount` |          |
| Network         | `chain`  | optional |

| Output   | Type     | Notes |
| -------- | -------- | ----- |
| Exec     | `exec`   |       |
| Tx hash  | `txHash` |       |
| Received | `amount` |       |

| Setting                | Value               | Default |
| ---------------------- | ------------------- | ------- |
| `slippagePct`          | number, 0 to 50     | `1`     |
| `deadlineSeconds`      | integer, 10 to 3600 | `300`   |
| `waitForConfirmations` | integer, 0 to 20    | `1`     |

**Side effects:** sends transactions.

**Example:** Buy TEST with 5 USDC, with at most 1 % slippage.

### Sell Token

`action.sellToken`

Sells an exact amount of a token on a DEX. Without Receive it sells for the native coin.

| Input          | Type     | Notes    |
| -------------- | -------- | -------- |
| Exec           | `exec`   |          |
| From wallet    | `wallet` |          |
| Amount to sell | `amount` |          |
| Receive        | `token`  | optional |
| Network        | `chain`  | optional |

| Output   | Type     | Notes |
| -------- | -------- | ----- |
| Exec     | `exec`   |       |
| Tx hash  | `txHash` |       |
| Received | `amount` |       |

| Setting                | Value               | Default |
| ---------------------- | ------------------- | ------- |
| `slippagePct`          | number, 0 to 50     | `1`     |
| `deadlineSeconds`      | integer, 10 to 3600 | `300`   |
| `waitForConfirmations` | integer, 0 to 20    | `1`     |

**Side effects:** sends transactions.

**Example:** Sell 100 TEST for USDC.

### Sell Batch

`action.sellBatch`

Sells several tokens, each in its own transaction, so one failure does not undo the rest. On Solana a single confirmation lists every sale. Without Receive it sells for the native coin.

| Input       | Type          | Notes    |
| ----------- | ------------- | -------- |
| Exec        | `exec`        |          |
| From wallet | `wallet`      |          |
| Tokens      | `list<token>` |          |
| Receive     | `token`       | optional |
| Network     | `chain`       | optional |

| Output         | Type          | Notes |
| -------------- | ------------- | ----- |
| Exec           | `exec`        |       |
| Total received | `amount`      |       |
| Sold           | `number`      |       |
| Failed         | `number`      |       |
| Failed tokens  | `list<token>` |       |
| Summary        | `string`      |       |

| Setting                | Value                | Default      |
| ---------------------- | -------------------- | ------------ |
| `sell`                 | `percent`, `amounts` | `"percent"`  |
| `percent`              | number, 0.01 to 100  | `100`        |
| `onFailure`            | `continue`, `stop`   | `"continue"` |
| `slippagePct`          | number, 0 to 50      | `1`          |
| `deadlineSeconds`      | integer, 10 to 3600  | `300`        |
| `waitForConfirmations` | integer, 0 to 20     | `1`          |

**Side effects:** sends transactions.

**Example:** Sell half of every token a wallet holds.

### Bundle

`action.bundle`

Sends the transactions of the blocks on its Transactions output together, in order: all of them land in the same block, or none does. From one or several of your Solana wallets, up to 5.

| Input   | Type    | Notes    |
| ------- | ------- | -------- |
| Exec    | `exec`  |          |
| Network | `chain` | optional |

| Output        | Type     | Notes |
| ------------- | -------- | ----- |
| Transactions  | `exec`   |       |
| Completed     | `exec`   |       |
| Failed        | `exec`   |       |
| Count         | `number` |       |
| Why it failed | `string` |       |

| Setting                | Value                 | Default |
| ---------------------- | --------------------- | ------- |
| `tip`                  | number, 0.000001 to 1 | `0.001` |
| `tries`                | integer, 1 to 5       | `2`     |
| `waitForConfirmations` | integer, 0 to 20      | `1`     |

**Side effects:** sends transactions.

**Example:** Buy with two wallets in the same block, or with neither.

### Approve Token

`action.approveToken`

Lets a contract spend an exact amount of a token. An amount of zero revokes the approval.

| Input   | Type      | Notes    |
| ------- | --------- | -------- |
| Exec    | `exec`    |          |
| Wallet  | `wallet`  |          |
| Spender | `address` |          |
| Amount  | `amount`  |          |
| Network | `chain`   | optional |

| Output  | Type     | Notes |
| ------- | -------- | ----- |
| Exec    | `exec`   |       |
| Tx hash | `txHash` |       |

| Setting                | Value            | Default |
| ---------------------- | ---------------- | ------- |
| `waitForConfirmations` | integer, 0 to 20 | `1`     |

**Side effects:** sends transactions.

**Example:** Revoke an old approval by approving 0 USDC.

## Tokens

Create your own tokens and manage them.

### Create Token

`token.create`

Creates a Solana token with its name and image in one transaction. Without a launchpad, its supply goes to the creator; on pump.fun or Meteora it goes on sale, and First buy buys some for the creator before anyone else.

| Input        | Type     | Notes             |
| ------------ | -------- | ----------------- |
| Exec         | `exec`   |                   |
| Creator      | `wallet` |                   |
| Name         | `string` |                   |
| Symbol       | `string` |                   |
| Description  | `string` | optional          |
| Metadata URI | `string` | optional          |
| Supply       | `number` | default `1000000` |
| Network      | `chain`  | optional          |

| Output   | Type     | Notes |
| -------- | -------- | ----- |
| Exec     | `exec`   |       |
| Token    | `token`  |       |
| You hold | `amount` |       |
| Tx hash  | `txHash` |       |

| Setting                | Value                          | Default        |
| ---------------------- | ------------------------------ | -------------- |
| `provider`             | `native`, `pumpfun`, `meteora` | `"native"`     |
| `dbcConfig`            | string                         | `""`           |
| `graduateAt`           | number, 1 to 100000            | `85`           |
| `standard`             | `token-2022`, `token`          | `"token-2022"` |
| `decimals`             | integer, 0 to 9                | `6`            |
| `revokeMint`           | boolean                        | `false`        |
| `revokeFreeze`         | boolean                        | `true`         |
| `revokeMetadata`       | boolean                        | `false`        |
| `image`                | string                         | `""`           |
| `waitForConfirmations` | integer, 0 to 20               | `1`            |

**Side effects:** sends transactions.

**Example:** Create 1,000,000 GOLD with a final supply.

### Mint To

`token.mintTo`

Makes more of a Solana token you hold the mint authority of. Without To, they go to the same wallet.

| Input          | Type      | Notes    |
| -------------- | --------- | -------- |
| Exec           | `exec`    |          |
| Mint authority | `wallet`  |          |
| Amount         | `amount`  |          |
| To             | `address` | optional |
| Network        | `chain`   | optional |

| Output  | Type     | Notes |
| ------- | -------- | ----- |
| Exec    | `exec`   |       |
| Tx hash | `txHash` |       |

| Setting                | Value            | Default |
| ---------------------- | ---------------- | ------- |
| `waitForConfirmations` | integer, 0 to 20 | `1`     |

**Side effects:** sends transactions.

**Example:** Mint another 500 GOLD to your Savings wallet.

### Revoke Authority

`token.revokeAuthority`

Gives up powers over a Solana token for good: making more of it (mint), freezing holders (freeze) or changing its name and image (metadata).

| Input     | Type     | Notes    |
| --------- | -------- | -------- |
| Exec      | `exec`   |          |
| Authority | `wallet` |          |
| Token     | `token`  |          |
| Network   | `chain`  | optional |

| Output  | Type     | Notes |
| ------- | -------- | ----- |
| Exec    | `exec`   |       |
| Tx hash | `txHash` |       |

| Setting                | Value            | Default |
| ---------------------- | ---------------- | ------- |
| `mint`                 | boolean          | `true`  |
| `freeze`               | boolean          | `true`  |
| `metadata`             | boolean          | `false` |
| `waitForConfirmations` | integer, 0 to 20 | `1`     |

**Side effects:** sends transactions.

**Example:** Make the supply of GOLD final before you share it.

### Token Status

`token.status`

Where a Solana token stands with its launchpad: how much of its curve has sold, and whether it graduated to an exchange.

| Input | Type    | Notes |
| ----- | ------- | ----- |
| Token | `token` |       |

| Output              | Type      | Notes |
| ------------------- | --------- | ----- |
| Progress (%)        | `number`  |       |
| On its curve        | `boolean` |       |
| Waiting to graduate | `boolean` |       |
| Graduated           | `boolean` |       |
| Launchpad           | `string`  |       |

**Side effects:** reads the network or your wallets.

**Example:** Sell only after TEST has graduated.

### Graduate Token

`token.graduate`

Moves a launchpad token whose curve sold out to its exchange. Any wallet can do it. On a real network the launchpad usually does it first; on a fork nobody else will.

| Input   | Type     | Notes    |
| ------- | -------- | -------- |
| Exec    | `exec`   |          |
| Paid by | `wallet` |          |
| Token   | `token`  |          |
| Network | `chain`  | optional |

| Output  | Type     | Notes |
| ------- | -------- | ----- |
| Exec    | `exec`   |       |
| Tx hash | `txHash` |       |

| Setting                | Value            | Default |
| ---------------------- | ---------------- | ------- |
| `waitForConfirmations` | integer, 0 to 20 | `1`     |

**Side effects:** sends transactions.

**Example:** Graduate TEST once Token Status says it is waiting.

## Safety

Checks and confirmations before acting.

### Token Safety Check

`safety.checkToken`

Simulates buying and selling a token. Goes through No if it cannot be sold, its pool holds almost nothing, or a tax is above the limit. Admin controls (owner, proxy, mint, pause, blacklist) are warnings unless you treat them as blocking.

| Input | Type    | Notes |
| ----- | ------- | ----- |
| Exec  | `exec`  |       |
| Token | `token` |       |

| Output     | Type      | Notes |
| ---------- | --------- | ----- |
| Yes        | `exec`    |       |
| No         | `exec`    |       |
| Blocking   | `boolean` |       |
| Warnings   | `string`  |       |
| Buy tax %  | `number`  |       |
| Sell tax % | `number`  |       |
| Risk score | `number`  |       |

| Setting                        | Value            | Default |
| ------------------------------ | ---------------- | ------- |
| `maxTaxPct`                    | number, 0 to 100 | `10`    |
| `treatAdminControlsAsBlocking` | boolean          | `false` |

**Side effects:** reads the network or your wallets.

**Example:** Put it before Buy Token and connect Yes.

### Require Confirmation

`safety.requireConfirmation`

Asks you before continuing. Simulation approves automatically.

| Input   | Type     | Notes                                  |
| ------- | -------- | -------------------------------------- |
| Exec    | `exec`   |                                        |
| Message | `string` | default `"Continue with this script?"` |

| Output   | Type   | Notes |
| -------- | ------ | ----- |
| Approved | `exec` |       |
| Rejected | `exec` |       |

**Side effects:** none.

**Example:** Ask before selling everything.

## Lists

Several wallets, tokens or values at once.

### Wallet List

`list.wallets`

Several of your wallets as a list: the ones you choose, or all of one network.

| Output  | Type           | Notes |
| ------- | -------------- | ----- |
| Wallets | `list<wallet>` |       |

| Setting     | Value                             | Default    |
| ----------- | --------------------------------- | ---------- |
| `use`       | `chosen`, `all EVM`, `all Solana` | `"chosen"` |
| `walletIds` | array                             | `[]`       |

**Side effects:** reads the network or your wallets.

**Example:** Connect it to For Each to pay from every wallet.

### Token List

`list.tokens`

Several tokens by their addresses, one per line. Write native for the native coin. Symbols and decimals are read from the network.

| Input   | Type    | Notes    |
| ------- | ------- | -------- |
| Network | `chain` | optional |

| Output | Type          | Notes |
| ------ | ------------- | ----- |
| Tokens | `list<token>` |       |

| Setting     | Value | Default |
| ----------- | ----- | ------- |
| `addresses` | array | `[]`    |

**Side effects:** reads the network or your wallets.

**Example:** List the tokens to sell, then connect it to Sell Batch.

### Token Holdings

`list.holdings`

Every token a Solana wallet holds, with how much of each, except SOL. Filters leave out what you do not want to touch.

| Input        | Type                  | Notes    |
| ------------ | --------------------- | -------- |
| Wallet       | `wallet` or `address` |          |
| Only these   | `list<token>`         | optional |
| Except these | `list<token>`         | optional |
| Network      | `chain`               | optional |

| Output  | Type           | Notes |
| ------- | -------------- | ----- |
| Tokens  | `list<token>`  |       |
| Amounts | `list<amount>` |       |
| Count   | `number`       |       |

| Setting            | Value                | Default |
| ------------------ | -------------------- | ------- |
| `minValue`         | number, 0 to 1000000 | `0`     |
| `hideCollectibles` | boolean              | `true`  |
| `hideFrozen`       | boolean              | `true`  |

**Side effects:** reads the network or your wallets.

**Example:** List everything but USDC, then connect it to Sell Batch.

### Make List

`list.make`

Joins values into one list, in order. An input also takes a whole list, so it can join lists.

| Input  | Type                       | Notes    |
| ------ | -------------------------- | -------- |
| Item 1 | `wallet` or `list<wallet>` | optional |
| Item 2 | `wallet` or `list<wallet>` | optional |

| Output | Type           | Notes |
| ------ | -------------- | ----- |
| List   | `list<wallet>` |       |

| Setting | Value                                                      | Default    |
| ------- | ---------------------------------------------------------- | ---------- |
| `type`  | `wallet`, `token`, `amount`, `address`, `number`, `string` | `"wallet"` |
| `items` | integer, 1 to 8                                            | `2`        |

**Side effects:** none.

**Example:** Put two wallets together, or add one token to a list.

## Data

Values: amounts, tokens, networks, math.

### Amount

`data.amount`

An exact amount of a token. A number wired to Override replaces the value typed into the block.

| Input    | Type     | Notes    |
| -------- | -------- | -------- |
| Token    | `token`  |          |
| Override | `number` | optional |

| Output | Type     | Notes |
| ------ | -------- | ----- |
| Amount | `amount` |       |

| Setting | Value  | Default |
| ------- | ------ | ------- |
| `value` | string | `"0"`   |

**Side effects:** none.

**Example:** 5 USDC.

### Token

`data.token`

A token by its address (an ERC-20 contract on EVM, a mint on Solana), or the native coin. Its symbol and decimals are read from the network.

| Input   | Type    | Notes    |
| ------- | ------- | -------- |
| Network | `chain` | optional |

| Output | Type    | Notes |
| ------ | ------- | ----- |
| Token  | `token` |       |

| Setting   | Value | Default    |
| --------- | ----- | ---------- |
| `address` | text  | `"native"` |

**Side effects:** reads the network or your wallets.

**Example:** Paste the address of the token you want to buy.

### Chain

`data.chain`

A network.

| Output  | Type    | Notes |
| ------- | ------- | ----- |
| Network | `chain` |       |

| Setting | Value                                                                                                                                                                                                                                                                                                       | Default          |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `chain` | `anvil-base-fork`, `anvil-arbitrum-fork`, `anvil-optimism-fork`, `anvil-polygon-fork`, `anvil-bnb-fork`, `base-sepolia`, `arbitrum-sepolia`, `op-sepolia`, `polygon-amoy`, `bnb-testnet`, `sepolia`, `base`, `arbitrum`, `optimism`, `polygon`, `bnb`, `ethereum`, `solana-fork`, `solana-devnet`, `solana` | `"base-sepolia"` |

**Side effects:** none.

**Example:** Base Sepolia, connected to the Network input of a Transfer.

### Number

`data.number`

A number, for counts, percentages and seconds. Use Amount for money.

| Output | Type     | Notes |
| ------ | -------- | ----- |
| Value  | `number` |       |

| Setting | Value  | Default |
| ------- | ------ | ------- |
| `value` | number | `0`     |

**Side effects:** none.

**Example:** 4, connected to Times in Repeat N.

### Math

`data.math`

Calculates with two numbers, or with amounts of the same token. Amounts stay exact and round down.

| Input | Type     | Notes |
| ----- | -------- | ----- |
| A     | `number` |       |
| B     | `number` |       |

| Output | Type     | Notes |
| ------ | -------- | ----- |
| Result | `number` |       |

| Setting     | Value                                                 | Default    |
| ----------- | ----------------------------------------------------- | ---------- |
| `valueType` | `number`, `amount`                                    | `"number"` |
| `operation` | `add`, `subtract`, `multiply`, `divide`, `min`, `max` | `"add"`    |

**Side effects:** none.

**Example:** Take 30 % of a balance: amount × 0.3.

### Compare

`data.compare`

Compares two numbers, or two amounts of the same token.

| Input | Type     | Notes |
| ----- | -------- | ----- |
| A     | `number` |       |
| B     | `number` |       |

| Output | Type      | Notes |
| ------ | --------- | ----- |
| Result | `boolean` |       |

| Setting     | Value                        | Default    |
| ----------- | ---------------------------- | ---------- |
| `valueType` | `number`, `amount`           | `"number"` |
| `operator`  | `=`, `≠`, `<`, `≤`, `>`, `≥` | `"="`      |

**Side effects:** none.

**Example:** Balance ≥ 10 USDC, connected to Condition in Branch.

### Token Price

`data.tokenPrice`

What one whole token is worth in another token. Without In it uses the native coin of the same network. Source says where the price came from: on Solana Pyth's on-chain feeds, a launchpad's bonding curve or pool, or Jupiter when nothing on chain knows; on EVM the exchange's quote. While a price cannot be read, the block waits and tries again.

| Input | Type    | Notes    |
| ----- | ------- | -------- |
| Token | `token` |          |
| In    | `token` | optional |

| Output | Type     | Notes |
| ------ | -------- | ----- |
| Price  | `amount` |       |
| Source | `string` |       |

**Side effects:** reads the network or your wallets.

**Example:** Price of TEST in USDC.

## Output

Logs, notifications and variables.

### Log

`output.log`

Writes a message to the console.

| Input   | Type     | Notes |
| ------- | -------- | ----- |
| Exec    | `exec`   |       |
| Message | `string` |       |

| Output | Type   | Notes |
| ------ | ------ | ----- |
| Exec   | `exec` |       |

| Setting | Value                            | Default  |
| ------- | -------------------------------- | -------- |
| `level` | `debug`, `info`, `warn`, `error` | `"info"` |

**Side effects:** none.

**Example:** Connect Received from Buy Token to log how much you got.

### Notify

`output.notify`

Sends a message through Telegram. Simulation only logs it.

| Input   | Type     | Notes |
| ------- | -------- | ----- |
| Exec    | `exec`   |       |
| Message | `string` |       |

| Output | Type   | Notes |
| ------ | ------ | ----- |
| Exec   | `exec` |       |

**Side effects:** changes something outside the script.

**Example:** Tell me when the weekly purchase is done.

### Set Variable

`output.setVariable`

Remembers a value for later blocks of the same run.

| Input | Type     | Notes |
| ----- | -------- | ----- |
| Exec  | `exec`   |       |
| value | `number` |       |

| Output | Type   | Notes |
| ------ | ------ | ----- |
| Exec   | `exec` |       |

| Setting | Value                                                                                                                                                                                    | Default    |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `name`  | string                                                                                                                                                                                   | required   |
| `type`  | `wallet`, `amount`, `number`, `address`, `chain`, `token`, `boolean`, `string`, `txHash`, `list<wallet>`, `list<token>`, `list<amount>`, `list<address>`, `list<number>`, `list<string>` | `"number"` |

**Side effects:** none.

**Example:** Keep the total spent so far.

### Get Variable

`output.getVariable`

Reads a value that Set Variable remembered earlier in the run.

| Output | Type     | Notes |
| ------ | -------- | ----- |
| value  | `number` |       |

| Setting | Value                                                                                                                                                                                    | Default    |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| `name`  | string                                                                                                                                                                                   | required   |
| `type`  | `wallet`, `amount`, `number`, `address`, `chain`, `token`, `boolean`, `string`, `txHash`, `list<wallet>`, `list<token>`, `list<amount>`, `list<address>`, `list<number>`, `list<string>` | `"number"` |

**Side effects:** none.

**Example:** Log the total spent at the end.
