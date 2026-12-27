# Milestone 7 — independent review of the new-account key

The owner approved one short review for phase B, limited to the temporary key of an account being
created (ADR-0023 §3). A fresh agent that had not seen the implementation reasoning reviewed the
code of 2026-12-19. It only read code and ran nothing. Its brief was the owner's requirement:
the key is generated fresh, kept in memory only, used once and wiped, never written to disk, logs or
the journal, and crash-and-resume still works if the runner dies between signing and landing.

This is a condensed version of its report. Line numbers refer to the code before the fixes. What was
done is in [the response](#response).

## Verdict

The signing mechanism is sound. It found no way for the key to leak, no way to get a second
signature for anything else, and no path that leaves the key unwiped. No high or medium findings.

## Findings

| #   | Severity | Finding                                                                                                                                                                                                                                                                                                        |
| --- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| K1  | Low      | **A landed creation can be judged expired, and a resume then makes a second token.** `#settle` asks the RPC again even for a confirmed row. If the RPC forgot that signature, three looks past the last valid block mark it expired. The second creation would still need approval. (`solana-pipeline.ts:416`) |
| K2  | Low      | **The pipeline does not show or record the new address itself.** Both depend on the caller adding it. A caller that forgets leaves a confirmed creation without an address in the history. (`solana-pipeline.ts:273`, `330`)                                                                                   |
| K3  | Low      | **"A resumed step never gets here" was a comment, not a rule.** A caller that skips `resume` would hold a new, never-created address while the old transaction settles. (`solana-pipeline.ts:203`)                                                                                                             |
| K4  | Low      | **The crash tests cover only a crash after sending**, not between signing and journaling, or between journaling and sending. Both work by reading. (`new-account.test.ts:182`)                                                                                                                                 |
| K5  | Info     | **Misleading refusal after an auto-lock.** The key was correctly wiped, but the message talks about something else. (`keystore.ts:471`)                                                                                                                                                                        |

It also suggested one more assertion in `write-paths.test.ts`, and how to add launchpads safely:
match the whole discriminator, take the account position from the IDL, test that another instruction
of the same program is refused, and add only instructions that always create the account.

## Questions asked

1. **Can the key leak?** Clean. It exists only in a private map; signing returns only the wire bytes.
   Not assessed: operating system swap or memory dumps, which apply equally to wallet keys.
2. **Can the second signature be misused?** Clean. The signers must be exactly the wallet and the
   account, the message must create it, and the approval is tied to that message and used once.
   Schedules are refused twice.
3. **Is it always wiped?** Clean: after signing, on a decline, a failed simulation, an error, a
   locked vault, a shutdown, the kill switch and a timeout.
4. **Crash and resume?** Works, apart from K1.
5. **Was the rule "only the wallet signs" weakened?** No. Without a new account the check is the same
   as before.

## Response

All five findings were fixed on 2026-12-19, in the commit that adds this file.

- **K1:** a confirmed transaction never becomes expired. Before a creation counts as expired, the
  pipeline checks whether its account exists on the chain. In both cases the step fails with "it
  landed, and was not sent again".
- **K2, K3:** `withNewAccount` is gone. `sendCreating` finishes what the step already signed before
  it makes a key, adds the **New address** line to the dialog and the journal, and returns the
  address from the journal.
- **K4:** tests now crash the runner at the journal and broadcast stages too.
- **K5:** a missing key has its own message.
- The extra assertion was added. The launchpad advice is applied with each launchpad.
