# Milestone 8: auto-signing

- Date: 2026-12-28
- Scope: only what signs without asking (ADR-0028 §C): signing what no active rule covers, going past a cap,
  stopped rules that still sign, and keys that stay in memory.
- By an AI agent that had not seen the reasoning behind the code. It is not an audit by an outside party.

No way past a cap was found, and nothing critical. All five findings were fixed in the same pull request, each
with a test that fails without its fix.

| #   | Severity  | Finding                                                                                                                                             | Fix                                                                                                        |
| --- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 1   | Important | A transaction that matched a rule and was waiting for its turn was still signed after the rule was **edited**: only the rule's ID was checked again | The terms it matched must still be the rule's when it is signed. Renewing or resuming does not change them |
| 2   | Important | A pause, "Pause all" or a deletion was undone when a renewal, an edit or a resume was checking the password at that moment                          | A stop wins over a start under way, from the start of the request                                          |
| 3   | Minor     | The same for schedules. Deleting one while it was renewed left a grant nobody could use, with its key in memory until it expired                    | The same                                                                                                   |
| 4   | Minor     | Locking the vault while an unlock was checking the password left it unlocked (from before auto-signing)                                             | The lock wins                                                                                              |
| 5   | Minor     | The key of a wallet removed from Hilo stayed in the rules that held it until they stopped. Nothing could sign with it                               | It is wiped with the removal                                                                               |

**Left as it is, for the owner to decide:** a rule's tokens are those that may **leave** the wallet. A rule for
swaps with ETH lets a script buy any token with it, within the ETH amounts.

**Not covered:** real RPC and Jito behavior, and the Chainlink feed addresses.
