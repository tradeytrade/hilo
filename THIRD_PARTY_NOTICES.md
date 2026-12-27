# Third-party notices

Hilo's own code is under the [MIT license](LICENSE). This file lists what in the repository comes from
others. Packages installed by pnpm keep their own licenses, in `node_modules`: the ones Hilo ships in
its builds are MIT, ISC, Apache-2.0, BSD-3-Clause, 0BSD and, for the fonts, OFL-1.1.

| What                              | Where                                                           | From                                                                                                               | Terms                                                                                                                                  |
| --------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| Network logos                     | `apps/editor/src/networks/logos/`                               | Each network ([sources](apps/editor/src/networks/logos/README.md))                                                 | Trademarks of their owners, used only to say which network is which. Not covered by Hilo's license. `solana.svg` is Hilo's own drawing |
| IBM Plex Sans and Mono            | Installed by pnpm                                               | [IBM](https://github.com/IBM/plex), packaged by Fontsource                                                         | OFL-1.1                                                                                                                                |
| BIP-39 test vectors               | `apps/runner/src/keystore/vectors/bip39-vectors.json`           | [trezor/python-mnemonic](https://github.com/trezor/python-mnemonic)                                                | MIT                                                                                                                                    |
| BIP-32 and SLIP-0010 test vectors | `apps/runner/src/keystore/vectors/`                             | The [BIP-32](https://github.com/bitcoin/bips) and [SLIP-0010](https://github.com/satoshilabs/slips) specifications | Test values from the specifications                                                                                                    |
| A Solana derivation example       | `apps/runner/src/keystore/vectors/solana-cookbook-vectors.json` | The [Solana cookbook](https://solana.com/developers/cookbook)                                                      | One public test phrase and its addresses                                                                                               |
| Meteora interface                 | `packages/chain/src/solana/idl/dbc.json`                        | `@meteora-ag/dynamic-bonding-curve-sdk` 2.0.1                                                                      | MIT                                                                                                                                    |
| PumpSwap interface                | `packages/chain/src/solana/idl/pump-amm.json`                   | `@pump-fun/pump-sdk` 4.3.1                                                                                         | MIT                                                                                                                                    |

pump.fun publishes the description of its program
[without a license](https://github.com/pump-fun/pump-public-docs), so it is not included here: Hilo's tests have
their own, and an integration test downloads the official one to compare.

The recovery phrases and private keys in the test files are public examples from these sources, or the
well-known development accounts of anvil. **Never send anything to them.**

Hilo is not affiliated with or endorsed by any network, exchange or provider it names.
