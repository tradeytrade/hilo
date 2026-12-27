import { ZxcvbnFactory, type Score } from "@zxcvbn-ts/core";
import * as common from "@zxcvbn-ts/language-common";
import * as english from "@zxcvbn-ts/language-en";

/** At least this many characters, whatever the estimator says. */
export const MIN_PASSWORD_LENGTH = 12;
/**
 * zxcvbn score needed for a vault password. 3 means "safely unguessable": more than 10^8 guesses,
 * which scrypt at N=2^17 (roughly 0.3–1 s per guess) turns into years for one machine.
 */
export const MIN_PASSWORD_SCORE: Score = 3;

/** Words specific to Hilo that a password should not lean on. */
const HILO_WORDS = ["hilo", "vault", "wallet", "seed", "runner", "fork", "testnet", "anvil"];

const zxcvbn = new ZxcvbnFactory({
  translations: english.translations,
  graphs: common.adjacencyGraphs,
  dictionary: { ...common.dictionary, ...english.dictionary },
  useLevenshteinDistance: true,
});

export interface PasswordVerdict {
  readonly ok: boolean;
  readonly score: Score;
  /** Why it was refused, and what to do instead. Empty when ok. */
  readonly problem: string;
}

/** Judges a new vault password: long enough, and hard to guess. */
export function judgePassword(password: string): PasswordVerdict {
  const { score, feedback } = zxcvbn.check(password.slice(0, 256), HILO_WORDS);
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      score,
      problem: `Use a password of at least ${String(MIN_PASSWORD_LENGTH)} characters.`,
    };
  }
  if (score < MIN_PASSWORD_SCORE) {
    const hint = [feedback.warning, ...feedback.suggestions]
      .filter((text): text is string => text !== null && text !== "")
      .join(" ");
    return {
      ok: false,
      score,
      problem: `This password is too easy to guess.${hint === "" ? "" : ` ${hint}`} Try a few unrelated words.`,
    };
  }
  return { ok: true, score, problem: "" };
}
