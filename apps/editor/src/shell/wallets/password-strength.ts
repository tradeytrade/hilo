/**
 * Live feedback on a new vault password. The runner decides (apps/runner/src/keystore/
 * password-strength.ts); this mirrors its rules so the form can say why before submitting.
 */
export const MIN_PASSWORD_LENGTH = 12;
export const MIN_PASSWORD_SCORE = 3;

const HILO_WORDS = ["hilo", "vault", "wallet", "seed", "runner", "fork", "testnet", "anvil"];

export interface PasswordVerdict {
  readonly ok: boolean;
  /** zxcvbn score, 0 (trivial) to 4 (very hard to guess). */
  readonly score: number;
  readonly problem: string;
}

type Check = (password: string) => {
  score: number;
  feedback: { warning: string | null; suggestions: string[] };
};

let loading: Promise<Check> | undefined;

/** The estimator and its dictionaries are large, so they load only when a new password is typed. */
function estimator(): Promise<Check> {
  loading ??= Promise.all([
    import("@zxcvbn-ts/core"),
    import("@zxcvbn-ts/language-common"),
    import("@zxcvbn-ts/language-en"),
  ]).then(([core, common, english]) => {
    const zxcvbn = new core.ZxcvbnFactory({
      translations: english.translations,
      graphs: common.adjacencyGraphs,
      dictionary: { ...common.dictionary, ...english.dictionary },
      useLevenshteinDistance: true,
    });
    return (password) => zxcvbn.check(password.slice(0, 256), HILO_WORDS);
  });
  return loading;
}

export async function judgePassword(password: string): Promise<PasswordVerdict> {
  const { score, feedback } = (await estimator())(password);
  if (password.length < MIN_PASSWORD_LENGTH) {
    return {
      ok: false,
      score,
      problem: `At least ${String(MIN_PASSWORD_LENGTH)} characters.`,
    };
  }
  if (score < MIN_PASSWORD_SCORE) {
    const hint = [feedback.warning, ...feedback.suggestions]
      .filter((text): text is string => text !== null && text !== "")
      .join(" ");
    return {
      ok: false,
      score,
      problem: `Too easy to guess.${hint === "" ? "" : ` ${hint}`} Try a few unrelated words.`,
    };
  }
  return { ok: true, score, problem: "" };
}
