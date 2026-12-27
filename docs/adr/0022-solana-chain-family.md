# 0022. Solana as a second chain family

- Status: Accepted (2026-12-17), with the owner's changes and the spike results below
- Date: 2026-12-17

## Context

M7 adds Solana next to the EVM chains. Solana differs from EVM in almost every layer below the
graph: a different curve and derivation, base58 addresses, an accounts model where every token
balance lives in its own account, fees in lamports with compute-unit pricing, and transactions that
expire with their blockhash instead of being ordered by a nonce. The graph, the editor and the
runner were built for one family. The milestone's design principle is composable primitives: the
same nodes (Get Balance, Transfer, Buy/Sell Token, Token, Wallet, Chain) should work on both
families, and a script may use both, block by block.

Mainnet stays disabled for both families.

## Decision

### 1. Libraries: `@solana/kit` and the `@solana-program/*` clients

| Option                                                                                             | State (npm, 2026-12-17)                                                       | Verdict                                                                                                                          |
| -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `@solana/web3.js` 1.x                                                                              | Legacy line, maintenance only                                                 | No: class-based, `number` amounts, no tree shaking                                                                               |
| `@solana/web3.js` 3.x (3.2.1)                                                                      | The classic class API **rebuilt on Kit**, for migrating apps                  | No: a compatibility layer; we have nothing to migrate                                                                            |
| **`@solana/kit` 8.6.0**                                                                            | What the 2.x line of web3.js became; the official recommendation for new code | **Yes**: functional, tree-shakable, `bigint` everywhere, typed RPC, v0 transactions and lookup tables, like viem on the EVM side |
| `@solana-program/system` 0.16, `token` 0.19, `token-2022` 0.21, `compute-budget` 0.20, `memo` 0.16 | Generated clients for Kit                                                     | **Yes**: instruction builders and account decoders for each program, including the associated token account (ATA) helpers        |

Sources: the Solana JavaScript SDK docs (solana.com/docs/clients/official/javascript), the
web3.js 3.0 announcement, npm metadata. Before using an API, its installed type definitions are
checked in `node_modules` (project rule).

### 2. Keys: SLIP-0010 ed25519 from the same seed

- Solana wallet `i` is `m/44'/501'/i'/0'` from the **same BIP-39 seed** (Phantom's and Solflare's
  path). One backup covers both families; there is no new seed file and no change to the vault
  format.
- SLIP-0010 comes from **`micro-key-producer` 0.11** (`slip10.js`), by the author of
  `@scure`/`@noble`, built on audited noble primitives and actively maintained. The owner asked
  for a maintained library over our own code. It fits the wiping rule: we derive one level at a
  time with `deriveChild` and zero each intermediate node's `privateKey` and `chainCode`, which
  are plain `Uint8Array`s. That is best effort, as on the EVM path: the HMAC output buffers inside
  the library are not reachable. Only hardened derivation exists for ed25519, which this path
  already uses.
- **Verification:**
  - Both SLIP-0010 ed25519 test vectors, every step. They are copied from the spec into
    `keystore/vectors/`, as the BIP-32 ones are.
  - The Solana cookbook's "restore from mnemonic" example: a known mnemonic and the addresses it
    prints for `m/44'/501'/i'/0'`, which is what Phantom and Solflare derive.
  - A cross-check against an independent implementation (`ed25519-hd-key`, a dev dependency used
    in tests only).
- **Signing:** `@noble/curves` ed25519 over key bytes held in a `Uint8Array` and wiped after use.
  This is the same discipline as the secp256k1 path. The key never becomes a WebCrypto or Kit
  object, and Kit only compiles the message.
- **Wallets:** a wallet row gets a `family` (`evm | solana`), and indexes count per family.
  "New wallet" asks for the family. Restoring from the words must re-derive every saved wallet of
  both families, as it does today for EVM.

### 3. Chain family in values, pins and validation

- `ChainInfo` gains `family: "evm" | "solana"`. New networks:
  - `solana-fork`: Surfpool forking Solana mainnet state, local;
  - `solana-devnet`: the testnet;
  - `solana`: mainnet, behind the existing mainnet gate.
- **Pin types stay the same** (`wallet`, `address`, `token`, `chain`, `amount`, `txHash`); their
  **values** become unions discriminated by `family`:
  - EVM values keep their shape and gain `family: "evm"`. Zod defaults it, so every saved script
    still loads, with no migration.
  - Solana values: `address` is base58 and must decode to 32 bytes. `token` carries `mint`
    (or `native`), decimals and its token program (`token | token-2022`). `txHash` is a base58
    signature. Chains are identified by `key`; there is no numeric chain ID.
- **Validation** infers a family for each block. It joins the families of the block's literals,
  its wired inputs and its chain (or the script's default chain), and the family flows along data
  wires. A conflict is an error that names both sides, for example: "Transfer › To is a Solana
  address, but From is an EVM wallet. A block works on one network family." This is generic
  (union-find over blocks), so no node needs family-specific rules. A script may use both families
  in different blocks. Capabilities check the family again at run time.
- **Nodes:** Get Balance, Transfer, Buy Token, Sell Token, Token, Wallet and Chain work per family
  through their capabilities. Nothing is duplicated.

### 4. Transactions on Solana

| Concern              | EVM today           | Solana                                                                                                                                                                                                                                                                                                       |
| -------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Amounts              | wei, token decimals | lamports (9 decimals), token decimals: the same `Amount` (bigint + decimals + token)                                                                                                                                                                                                                         |
| Recipient of a token | the address         | the recipient's **associated token account**. It is created when missing, idempotently, in the same transaction; its **rent** (about 0.002 SOL; read from the chain with `getMinimumBalanceForRentExemption`, never hardcoded) is a separate line in the confirmation dialog and counts toward the SOL limit |
| Token programs       | ERC-20              | SPL Token and Token-2022, chosen by the mint's owner program. Token-2022 transfer fees are read and shown as "they receive". Mints with a **transfer hook** are refused with a clear message in Phase A (they need extra accounts)                                                                           |
| Fees                 | gas × fee per gas   | a base fee per signature (`getFeeForMessage`), plus a **priority fee**: compute-unit limit × price. The limit comes from simulation (units used × 1.2, capped at 1.4M). The price is the 75th percentile of `getRecentPrioritizationFees` for the writable accounts, which settings can override             |
| Confirmation         | receipts, N blocks  | **commitment**: reads use `confirmed`. A step succeeds at `confirmed`, or at `finalized` if the block says so (like the EVM "wait for confirmations" option)                                                                                                                                                 |
| Ordering             | nonce, per wallet   | none. Each transaction carries a **recent blockhash** and is valid until its `lastValidBlockHeight` (about 60–90 s). No nonce manager is needed. The per-wallet lock stays, for the limits                                                                                                                   |
| Simulation           | `eth_call`          | `simulateTransaction` with the accounts touched, so the dialog shows real balance changes ("you send 0.1 SOL, you receive 18.4 USDC")                                                                                                                                                                        |

**Approval and the blockhash.** On EVM an authorization binds the exact signed fields. A Solana
message contains its blockhash, which may expire while the dialog is open. So the authorization
binds the message **without** its blockhash: fee payer, instructions, lookup tables, compute limit
and price. After approval the pipeline sets a fresh blockhash and simulates again, and the
keystore compiles and signs only a message equal to the approved one in everything but the
blockhash. The single-use authorization and the `write-paths.test.ts` rules carry over unchanged.

**Journal, crash and resume.** Before broadcasting, the journal stores the signed bytes, the
signature and `lastValidBlockHeight`. On resume:

1. The signature has a status (`searchTransactionHistory: true`): wait for the commitment. Done.
2. No status yet, and the block height is at or below `lastValidBlockHeight`: send the **same
   bytes** again and keep watching. Never sign again.
3. No status, and the block height is above `lastValidBlockHeight`: the transaction **can never
   land**. Only now may the step build, approve and sign a new one.

This is safer than EVM: expiry proves the old transaction is dead, where a nonce gap only
suggests it.

**Speed up and Cancel.** There is no replace-by-fee. Two signed transactions with different
blockhashes or fees can **both** land, so "speed up" by re-signing would risk a double send.

- **Speed up** sends the same bytes again, more often, until it lands or expires. In the
  confirmation settings, "if it expires, retry with a higher priority fee" re-signs only after
  expiry, at most N times. Expiry makes that safe.
- **Cancel** stops sending the bytes again. The transaction is final once its blockhash expires,
  within about a minute, and the history shows "expires at block X".
- Durable nonces would remove expiry, and with it this safety property, so they are not used.

### 5. Networks and testing: Surfpool

| Option                                    | Windows 11 (this machine: no Docker, no WSL)       | Mainnet-state fork                                                                     | Notes                                                                                                                                                                 |
| ----------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `solana-test-validator` (Agave 4.5)       | **No native build** (the release ships Linux only) | `--clone` of named accounts and programs only                                          | Reliable on Linux CI                                                                                                                                                  |
| LiteSVM (npm `litesvm` 1.6.4)             | **No win32 package**                               | No (state loaded by hand)                                                              | In-process, no RPC server, so the runner's real client code cannot run against it                                                                                     |
| **Surfpool** (Solana Foundation, v1.10.0) | **`surfpool-windows-x64`** published               | **Yes, lazily**: accounts are fetched from a remote RPC when first touched, like anvil | Claims to be a drop-in for `solana-test-validator` (same JSON-RPC and websockets); cheatcodes (`surfnet_setAccount`, `surfnet_setTokenAccount`, `surfnet_timeTravel`) |

**Decision: Surfpool for both the fork and the integration tests**, pinned to one version with
its SHA-256 recorded (v1.10.0; v1.11.0 has no binaries yet).

- Found like anvil: `SURFPOOL_PATH`, then `PATH`, then its default install folder.
- CI downloads the pinned Linux build and checks its digest.
- If the spike below shows that Surfpool cannot run an empty offline chain, integration tests on
  Linux CI fall back to `solana-test-validator`, and on Windows they skip with an explanation.

The fork reads mainnet state from `SOLANA_MAINNET_RPC_URL` in `.env`: read-only, used only by
Surfpool, with the public `https://api.mainnet-beta.solana.com` as the default. Devnet
(`https://api.devnet.solana.com` by default, `SOLANA_DEVNET_RPC_URL` to override) is the
testnet. Its genesis hash is checked on startup, the way chain IDs are checked today.

### 6. Swaps: Jupiter Swap API V2 `/build`

- Jupiter's docs say it is "deployed on Solana mainnet only", so **swaps run on the Solana fork**
  (real mainnet pools, local execution) and are refused on devnet with an explanation.
- `/swap/v1` (Metis) and Ultra are being replaced by Swap API V2. Its **`/build`** endpoint
  returns raw instructions (setup with ATA creation, swap, cleanup, priority fee) and lookup
  tables. We add the compute limit, compile a v0 message, and the transaction goes through **our**
  pipeline: simulate, confirm, sign, journal, broadcast. It is never handed to Jupiter to execute.
- The adapter implements the existing DEX interface (quote, build, simulate) behind
  `DexCapability`. The route labels are shown in the dialog.
- **On the fork, routing is limited to venues whose state is on chain** (`dexes=Whirlpool,
Raydium, Raydium CLMM, Meteora DLMM`). The spike showed why: an unrestricted route went
  through BisonFi, a market maker that reprices every slot. On a fork its state is frozen, so the
  swap paid out less than quoted and failed Jupiter's slippage check (error 6001). Restricted, the
  same swap landed. The list is a setting, and only the fork uses it.
  **Amended 2026-12-27:** Raydium CLMM is asked for only when the other three have no route. It has many
  small pools whose price moves within seconds, so the fork's copy was often from another moment than
  the quote: such swaps gave 4 to 10 % less than quoted, or failed. Without it, 20 of 20 test runs passed.
- Keyless access is limited to 0.5 requests a second. An optional `JUPITER_API_KEY` in `.env`
  raises that (the free tier gives 1/s).
- **Privacy:** a quote sends the mint pair, the amount and the wallet's public address to
  Jupiter. That is inherent to using an aggregator; `docs/SOLANA.md` will say so.
- The Jupiter v6 program ID and the SPL Token, Token-2022, ATA, System and Compute Budget program
  IDs are recorded with their official sources (ADR-0020) and checked on startup: the account
  exists and is executable.

### 7. Editor, schedules, limits

- **Editor:**
  - The network selector groups networks by family.
  - The Wallets tab shows each family's wallets, with SOL and SPL token balances
    (`getTokenAccountsByOwner` for both token programs).
  - The confirmation dialog shows rent, priority fee, compute limit, route and the simulated
    balance changes.
  - Explorer links point to the Solana Explorer: `?cluster=devnet` on devnet, and
    `?cluster=custom&customUrl=http://127.0.0.1:8899` for the local fork, which works because the
    explorer runs in the browser.
- **Browser simulation:** `SimulatedWorld` gains a Solana family (base58 addresses, SOL, token
  accounts and rent), so Solana scripts and the template simulate like EVM ones.
- **Schedule grants (ADR-0019)** extend as follows:
  - Budgets are keyed by mint. Fees, priority fees and rent count toward the SOL total.
  - Recipients are base58 addresses.
  - "May swap" allows only these programs: System, Compute Budget, Token, Token-2022, ATA, Memo
    and Jupiter.
  - The check uses the **simulated balance changes**: only budgeted tokens may decrease, and the
    output must arrive in the grant wallet. That works without decoding Jupiter's routes.
- **Spending limits** work per chain and token key, as today.
- **Template:** Weekly DCA on Solana, buying USDC with SOL through Jupiter on the fork. The USDC
  mint is taken from Circle's docs and checked on startup.

### 8. Documentation

`docs/SOLANA.md` will explain the differences from EVM in plain language, with pointers into the
code: accounts and rent, token accounts, fees and compute units, commitment, and expiry instead
of nonces.

## Consequences

- One seed and one backup cover both families. Every value that names a chain, token, wallet or
  address now carries a family. That is a broad but mechanical change, made safe by zod defaults.
- Validation catches mixed-family wiring before a run, with a message that says what to change.
- The pipeline keeps one set of stages, with a family adapter underneath (`EvmTxChain` today,
  plus `SolanaTxChain`).
- Swaps on Solana need the fork, the network, and Jupiter's public API. Devnet runs transfers and
  token operations only.
- Surfpool becomes a second local tool next to anvil. It is pinned, and it has a fallback for CI.
- **Not covered by this decision** (Phase B, or later):
  - token creation and launchpads;
  - list pins and batches;
  - Jito bundles;
  - Token-2022 transfer hooks;
  - mainnet on either family.

## Spike results (2026-12-17)

All four open points were checked against Surfpool v1.10.0 on this machine. The download was
verified against the release's SHA-256, `f6d4203a498d1b1ec875e0da56c10b18dff24e67b88f8bcdebb697f199b78fdf`.

1. **Surfpool on Windows:** works.
   - `surfpool start --offline` gives an empty chain where airdrops, transfers, rent and the
     preloaded SPL Token program all work. So **no `solana-test-validator` fallback is needed**.
   - `--rpc-url <url>` forks mainnet lazily.
   - Flags we use: `--port`, `--ws-port`, `--tpu-quic-port 0`, `--no-tui`, `--no-studio`,
     `--no-deploy`, `--ci`, `-y`, `-q 0`, and `--genesis-hash` for a stable identity offline.
   - Offline, rent for a 165-byte token account is 1,488,440 lamports, which differs from
     mainnet's. That confirms rent must be read from the chain.
2. **Cookbook vector:** the mnemonic and ten addresses come from the cookbook's source
   (`solana-foundation/solana-com`, `packages/docs-examples/cookbook/wallets/restore-from-mnemonic/`,
   commit `668ad36`). Its Kit and Python versions print the same addresses, and
   `micro-key-producer` reproduces them.
3. **Kit 8.6:**
   - A v0 message with lookup tables compiles (`compressTransactionMessageUsingAddressLookupTables`).
   - Instructions can name a signer by address only (`createNoopSigner`).
   - The compiled message bytes are signed with noble ed25519 outside Kit, and the transaction
     confirms.
   - The ATA, `transferChecked` and `transferCheckedWithFee` builders are in
     `@solana-program/token-2022`.
   - The compute-limit and price instructions come from `@solana-program/compute-budget` (Kit
     does not re-export them).
4. **Jupiter `/build` on the fork:**
   - SOL → USDC landed and paid more than the slippage minimum, once routing was limited to
     on-chain pools (see §6).
   - Its response includes `addressesByLookupTableAddress` with the table contents, so no table
     account needs fetching.
   - The public mainnet RPC was enough for this single swap: about 30 accounts fetched lazily.
     For CI and frequent use, a provider URL in `SOLANA_MAINNET_RPC_URL` is safer, because the
     public endpoint is rate-limited.

## Amendment: the fork's identity and replay safety (2026-12-17, step 4)

Found while building the chain layer, checked against Surfpool v1.10.0 and mainnet (read-only):

- **A Surfpool mainnet fork reports mainnet's genesis hash** (`5eykt4…`), so the genesis hash
  cannot tell the fork from mainnet. The fork is identified instead by Surfpool's own
  `surfnet_getSurfnetInfo` method, which a real cluster answers with "Method not found". Devnet
  is still identified by its genesis hash.
- **Surfpool's blockhashes are synthetic** (`SURFNETxSAFEHASHxxx…`), on the fork and offline, and
  mainnet's `isBlockhashValid` returns false for them. A transaction signed on the fork therefore
  cannot be replayed on mainnet, though the wallets are the same addresses there. This is the
  Solana counterpart of ADR-0010 (a fork never reuses a production chain ID). It is enforced, not
  assumed: the pipeline refuses to sign a fork transaction whose blockhash lacks that prefix
  (`isSafeBlockhash`), so a misconfigured RPC that hands out real blockhashes is caught.
- Program IDs are imported from the official program clients (`@solana-program/*`), not typed
  in. The Metaplex Token Metadata program (for SPL symbols) comes from its `declare_id!`; it is
  optional, and without it a token's symbol is its shortened mint address.
