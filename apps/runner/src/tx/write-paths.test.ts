import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * There is one way for a transaction to leave Hilo: the pre-flight pipeline. These checks read the
 * source, so a new file that signs or sends on its own fails here before it is ever run. ESLint
 * enforces the same for imports (`SIGNING` in eslint.config.js), which also catches aliases.
 *
 * The patterns match names, not calls, so `const { signTransaction } = keystore`,
 * `keystore["signTransaction"]` and `eth_sendTransaction` are caught too.
 */
const REPO = join(__dirname, "../../../..");
const ROOTS = ["apps", "packages", "scripts"].map((dir) => join(REPO, dir));
const SKIPPED = new Set(["node_modules", "dist", "coverage", ".turbo", "playwright-report"]);
const SOURCE = /\.(?:c|m)?[jt]sx?$/;
const TEST = /\.test\.(?:c|m)?[jt]sx?$/;

function sources(): { file: string; text: string }[] {
  const found: { file: string; text: string }[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIPPED.has(entry.name)) {
          walk(path);
        }
      } else if (SOURCE.test(entry.name) && !TEST.test(entry.name)) {
        found.push({
          file: relative(REPO, path).split(sep).join("/"),
          text: readFileSync(path, "utf8"),
        });
      }
    }
  };
  for (const root of ROOTS) {
    walk(root);
  }
  return found;
}

/** Each dangerous name, and the only files allowed to mention it. */
const ALLOWED: Record<string, { pattern: RegExp; files: string[] }> = {
  "broadcasting raw bytes": {
    pattern: /sendRawTransaction/,
    files: ["apps/runner/src/tx/tx-chain.ts"],
  },
  // The RPC that carries signed bytes, which on mainnet may be a protected one.
  "reaching the RPC that sends": {
    pattern: /\.sender\b|\[\s*["'`]sender["'`]\s*\]/,
    files: ["apps/runner/src/tx/solana-tx-chain.ts", "apps/runner/src/tx/tx-chain.ts"],
  },
  "calling the chain's broadcast": {
    pattern: /chain\.broadcast\b|\[\s*["'`]broadcast["'`]\s*\]/,
    files: ["apps/runner/src/tx/pipeline.ts", "apps/runner/src/tx/solana-pipeline.ts"],
  },
  "sending a bundle": {
    pattern: /chain\.sendBundle\b|["'`]sendBundle["'`]/,
    // The chain layer makes the call; only the pipeline asks for it.
    files: [
      "apps/runner/src/tx/solana-pipeline.ts",
      "apps/runner/src/tx/solana-tx-chain.ts",
      "packages/chain/src/solana/solana-clients.ts",
    ],
  },
  "letting a wallet sign or send on its own": {
    pattern:
      /sendTransaction|writeContract|deployContract|signMessage|signTypedData|signAuthorization|privateKeyToAccount|mnemonicToAccount|hdKeyToAccount/,
    // Test setup only: anvil's own unlocked dev account deploys test tokens; no key is held.
    // The token safety check trades on a throwaway local fork it starts and stops itself, from an
    // impersonated random address: no key exists, and its client only reaches that fork.
    // solana-tx-chain.ts broadcasts: Solana's RPC method for signed bytes is `sendTransaction`.
    files: [
      "apps/runner/src/testing/onchain-harness.ts",
      "apps/runner/src/safety/token-sandbox.ts",
      "apps/runner/src/tx/solana-tx-chain.ts",
    ],
  },
  "signing a transaction": {
    pattern: /signTransaction/,
    files: ["apps/runner/src/keystore/keystore.ts", "apps/runner/src/tx/pipeline.ts"],
  },
  "signing with a raw key": {
    pattern: /signWithKey/,
    files: ["apps/runner/src/keystore/keystore.ts", "apps/runner/src/keystore/sign-transaction.ts"],
  },
  "touching a private key": {
    pattern: /withPrivateKey/,
    // derivation.ts and solana-derivation.ts define it; secrets.ts builds the leak tests' list of
    // what must never appear.
    files: [
      "apps/runner/src/keystore/derivation.ts",
      "apps/runner/src/keystore/keystore.ts",
      "apps/runner/src/keystore/solana-derivation.ts",
      "apps/runner/src/security/secrets.ts",
    ],
  },
  // Solana (ADR-0022): an ed25519 signature, or a Kit signer that would hold a key. Signing belongs
  // to the keystore alone, as on EVM.
  "signing with an ed25519 key": {
    pattern:
      /ed25519\.sign\b|signBytes|KeyPairSigner|createKeyPair|generateKeyPair|SignersFromTransaction|WithSigners\b|partiallySignTransaction/,
    files: ["apps/runner/src/keystore/sign-solana.ts"],
  },
  "signing with a raw ed25519 key": {
    pattern: /ed25519SignWithKey/,
    files: ["apps/runner/src/keystore/keystore.ts", "apps/runner/src/keystore/sign-solana.ts"],
  },
  "signing a Solana transaction": {
    pattern: /signSolanaTransaction/,
    files: ["apps/runner/src/keystore/keystore.ts", "apps/runner/src/tx/solana-pipeline.ts"],
  },
  // The key of an account being created (ADR-0023 §3) lives between these two calls.
  "making a key for a new account": {
    pattern: /\.newAccount\(\)|dropNewAccount/,
    files: ["apps/runner/src/keystore/keystore.ts", "apps/runner/src/tx/solana-pipeline.ts"],
  },
  "issuing an authorization": {
    pattern: /issueAuthorization/,
    files: ["apps/runner/src/tx/authorization.ts", "apps/runner/src/tx/confirmations.ts"],
  },
  // A granted authorization skips the dialog: only the pipeline may ask for one, after it has
  // checked the grant's scope (M6 review R7).
  "minting a granted authorization": {
    pattern: /authorizeGranted/,
    files: [
      "apps/runner/src/tx/confirmations.ts",
      "apps/runner/src/tx/pipeline.ts",
      "apps/runner/src/tx/solana-pipeline.ts",
    ],
  },
  // The same for the owner's rules (ADR-0028 §C3): the pipeline asks after its simulation.
  "minting an authorization by rule": {
    pattern: /authorizePolicy/,
    files: [
      "apps/runner/src/tx/confirmations.ts",
      "apps/runner/src/tx/pipeline.ts",
      "apps/runner/src/tx/solana-pipeline.ts",
    ],
  },
};

describe("every on-chain write goes through the pipeline", () => {
  const files = sources();

  it("finds the source it guards, in every language and folder", () => {
    const names = files.map((source) => source.file);
    expect(names).toContain("apps/runner/src/tx/pipeline.ts");
    expect(names.some((name) => name.startsWith("scripts/"))).toBe(true);
    expect(names.some((name) => name.endsWith(".mjs"))).toBe(true);
    expect(files.length).toBeGreaterThan(50);
  });

  it("its patterns catch the usual ways around a call", () => {
    const { pattern: send } = ALLOWED["letting a wallet sign or send on its own"] ?? {};
    const { pattern: sign } = ALLOWED["signing a transaction"] ?? {};
    expect(send?.test(`request({ method: "eth_sendTransaction" })`)).toBe(true);
    expect(sign?.test(`keystore["signTransaction"](0, from, auth, tx)`)).toBe(true);
    expect(sign?.test("const { signTransaction: s } = keystore;")).toBe(true);
    // Kit's Solana calls are caught by the same names, or by the ed25519 rule.
    expect(send?.test("rpc.sendTransaction(wire, { encoding: 'base64' })")).toBe(true);
    const { pattern: ed } = ALLOWED["signing with an ed25519 key"] ?? {};
    for (const call of [
      "ed25519.sign(message, key)",
      "await createKeyPairSignerFromPrivateKeyBytes(bytes)",
      "signTransactionMessageWithSigners(message)",
      "await signBytes(privateKey, data)",
    ]) {
      expect(ed?.test(call)).toBe(true);
    }
  });

  for (const [what, { pattern, files: allowed }] of Object.entries(ALLOWED)) {
    it(`only expected files: ${what}`, () => {
      const users = files
        .filter((source) => pattern.test(source.text))
        .map((source) => source.file);
      expect(users.sort()).toEqual([...allowed].sort());
    });
  }

  it("the keystore checks the authorization before it touches the key", () => {
    const keystore = files.find((source) => source.file.endsWith("keystore/keystore.ts"));
    const body = keystore?.text.split("signTransaction(")[1] ?? "";
    expect(body.indexOf("consumeAuthorization(")).toBeGreaterThan(-1);
    expect(body.indexOf("consumeAuthorization(")).toBeLessThan(body.indexOf("withPrivateKey("));
    // The keys held for grants too: only `heldFor` reads them, after the authorization.
    expect(body.indexOf("consumeAuthorization(")).toBeLessThan(body.indexOf("heldFor(held"));
    // The other two are `holdsGrant`, which answers with a boolean, and `releaseGrant`, which wipes.
    expect(keystore?.text.match(/#grantKeys\.get\(/g)).toHaveLength(4);
    // Solana: the blockhash rule and the authorization, both before the key.
    const solana = keystore?.text.split("signSolanaTransaction(")[1] ?? "";
    const key = solana.indexOf("withPrivateKey(");
    expect(solana.indexOf("isSafeBlockhash(")).toBeGreaterThan(-1);
    expect(solana.indexOf("isSafeBlockhash(")).toBeLessThan(key);
    expect(solana.indexOf("consumeSolanaAuthorization(")).toBeGreaterThan(-1);
    expect(solana.indexOf("consumeSolanaAuthorization(")).toBeLessThan(key);
    for (const other of ["heldFor(held", "ed25519SignWithKey(accountKey"]) {
      expect(solana.indexOf(other)).toBeGreaterThan(solana.indexOf("consumeSolanaAuthorization("));
    }
  });

  it("every place that signs or sends refuses an unknown network first", () => {
    const textOf = (name: string): string =>
      files.find(({ file }) => file === `apps/runner/src/${name}`)?.text ?? "";
    // Before anything else in each: no earlier line could sign or send.
    const keystore = textOf("keystore/keystore.ts");
    expect(keystore).toMatch(/\): Hex \{\n\s+this\.#assertMaySignFor\(transaction\.chainId\);/);
    expect(keystore).toMatch(/signature: string \} \{\n\s+this\.#assertMaySignFor\(chainKey\);/);
    expect(keystore).toContain("    assertKnownNetwork(idOrKey);\n");
    for (const [name, calls] of [
      ["tx/tx-chain.ts", 1],
      ["tx/solana-tx-chain.ts", 2],
    ] as const) {
      const sends = textOf(name).match(
        /async (?:broadcast|sendBundle)\([^)]*\): Promise<void> \{\n\s+assertKnownNetwork\(chainKey\);/g,
      );
      expect(sends).toHaveLength(calls);
    }
  });

  it("the pipeline signs only after the confirmation stage", () => {
    const pipeline = files.find((source) => source.file.endsWith("tx/pipeline.ts"))?.text ?? "";
    for (const part of pipeline.split(/async (?:send|replace)\(/).slice(1)) {
      const authorize = part.indexOf("broker.authorize(");
      const sign = part.indexOf("signTransaction(");
      expect(authorize).toBeGreaterThan(-1);
      expect(sign).toBeGreaterThan(authorize);
    }
  });

  it("the Solana pipeline signs only after the confirmation and a second simulation", () => {
    const text = files.find((source) => source.file.endsWith("tx/solana-pipeline.ts"))?.text ?? "";
    const authorize = text.indexOf("broker.authorize(");
    const again = text.indexOf("#withinDeclared(intent, again.changes)");
    const sign = text.indexOf("signSolanaTransaction(");
    expect(authorize).toBeGreaterThan(-1);
    expect(again).toBeGreaterThan(authorize);
    expect(sign).toBeGreaterThan(again);
    expect(text.split("signSolanaTransaction(")).toHaveLength(2);
  });

  for (const [file, check, use] of [
    ["tx/pipeline.ts", "grants?.refusal(", "grants?.use("],
    ["tx/solana-pipeline.ts", "grants?.solanaRefusal(", "grants?.useSolana("],
  ] as const) {
    it(`${file} mints a granted authorization only after the grant refused nothing`, () => {
      const pipeline = files.find((source) => source.file.endsWith(file))?.text ?? "";
      const refusal = pipeline.indexOf(check);
      const granted = pipeline.indexOf("broker.authorizeGranted(");
      expect(refusal).toBeGreaterThan(-1);
      expect(granted).toBeGreaterThan(refusal);
      expect(pipeline.split("authorizeGranted(")).toHaveLength(2);
      // And uses the budget before it signs.
      const used = pipeline.indexOf(use);
      expect(used).toBeGreaterThan(granted);
      expect(pipeline.indexOf("keystore.sign")).toBeGreaterThan(used);
    });
  }

  it("a rule is asked about a simulated transaction, and signs only while it is active", () => {
    const textOf = (file: string): string =>
      files.find((source) => source.file.endsWith(file))?.text ?? "";
    const evm = textOf("tx/pipeline.ts");
    expect(evm.indexOf('#trace("simulate")')).toBeGreaterThan(-1);
    expect(evm.indexOf("rules?.evm(")).toBeGreaterThan(evm.indexOf('#trace("simulate")'));
    // On Solana it takes a `Prepared`, which only `#prepare` makes, after its simulation.
    const solana = textOf("tx/solana-pipeline.ts");
    const asks = solana.split("rules?.solana(").slice(1);
    expect(asks).toHaveLength(4);
    for (const ask of asks) {
      expect(ask.slice(0, 200)).toContain("askOf(prepared)");
    }
    for (const [text, signs] of [
      [evm, 1],
      [solana, 2],
    ] as const) {
      expect(text.split("this.#ruleStillActive(permit);")).toHaveLength(signs + 1);
      // Each authorization by rule names a permit: only `Rules.permit` makes one, charged.
      const mints = [...text.matchAll(/authorizePolicy\(([^)]*)\)/g)].map(([, args]) => args);
      expect(mints.every((args) => args?.endsWith(", permit.id"))).toBe(true);
    }
  });
});
