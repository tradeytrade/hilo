import { describe, expect, it } from "vitest";
import { newEntropy, wordsOf } from "../keystore/mnemonic";
import { findSecrets, secretsOf } from "./secrets";

/** Positive controls: the scanner must find every form of every secret it looks for. */
describe("the leak scanner", () => {
  const words = wordsOf(newEntropy());
  const secrets = secretsOf(words, "some password 123", 2);

  it("finds each secret in text, whatever the case", () => {
    for (const secret of secrets) {
      expect(findSecrets(secrets, `before ${secret.text.toUpperCase()} after`)).toContain(
        secret.name,
      );
    }
  });

  it("finds raw key bytes inside binary data", () => {
    for (const secret of secrets.filter((s) => s.bytes !== undefined)) {
      const file = Buffer.concat([
        Buffer.from([0, 1, 2]),
        Buffer.from(secret.bytes ?? []),
        Buffer.from([9]),
      ]);
      expect(findSecrets(secrets, file)).toContain(secret.name);
    }
  });

  it("finds three words in a row, spaced or as JSON", () => {
    expect(findSecrets(secrets, `x ${words.slice(5, 8).join(" ")} y`)).toContain("words 6-8");
    expect(findSecrets(secrets, JSON.stringify({ words: words.slice(10, 13) }))).toContain(
      "words 11-13 as JSON",
    );
  });

  it("finds backup answers that are not next to each other", () => {
    const answers = { "3": words[2], "9": words[8], "17": words[16] };
    expect(findSecrets(secrets, JSON.stringify({ answers }))).toEqual([
      "answer 3",
      "answer 9",
      "answer 17",
    ]);
  });

  it("does not flag text without secrets", () => {
    expect(findSecrets(secrets, "nothing to see here, 0x1234, Main wallet")).toEqual([]);
  });
});
