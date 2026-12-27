// @ts-check
import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import globals from "globals";
import tseslint from "typescript-eslint";

const NODE_BUILTINS = ["node:*", "fs", "path", "os", "child_process", "net", "http", "crypto"];
const REACT = ["react", "react/*", "react-dom", "react-dom/*", "radix-ui", "lucide-react"];
const VIEM = ["viem", "viem/*"];
const pkg = (/** @type {string[]} */ ...names) => names.map((n) => `@hilo/${n}`);

/**
 * Package dependency rules from docs/ARCHITECTURE.md §2, enforced at lint time.
 * `nodeInTests` allows Node built-ins in test files (e.g. reading fixtures).
 * @type {{ dir: string; banned: string[]; nodeInTests?: boolean; why: string }[]}
 */
const BOUNDARIES = [
  {
    dir: "packages/graph",
    banned: [...pkg("engine", "nodes", "chain", "ui"), ...REACT, ...VIEM, ...NODE_BUILTINS],
    nodeInTests: true,
    why: "@hilo/graph is pure and shared: it may only depend on zod.",
  },
  {
    dir: "packages/engine",
    banned: [...pkg("nodes", "chain", "ui"), ...REACT, ...VIEM, ...NODE_BUILTINS],
    nodeInTests: true,
    why: "@hilo/engine must run in the browser and in Node: no React, viem or Node APIs.",
  },
  {
    dir: "packages/nodes",
    banned: [...pkg("chain", "ui"), ...REACT, ...VIEM, ...NODE_BUILTINS],
    nodeInTests: true,
    why: "Nodes talk to capabilities (ctx), never to viem or Node APIs directly.",
  },
  {
    dir: "packages/chain",
    banned: [...pkg("engine", "nodes", "ui"), ...REACT],
    why: "@hilo/chain is the EVM layer: no UI and no engine coupling.",
  },
  {
    dir: "packages/ui",
    banned: [...pkg("graph", "engine", "nodes", "chain"), ...VIEM],
    nodeInTests: true,
    why: "@hilo/ui is presentation only: no domain logic.",
  },
  {
    dir: "apps/editor",
    banned: [...pkg("chain"), ...VIEM, ...NODE_BUILTINS],
    why: "The editor never touches keys or chains directly; the runner does.",
  },
];

/**
 * @param {string[]} banned
 * @param {string} why
 * @returns {import("eslint").Linter.RulesRecord}
 */
const restrict = (banned, why) => ({
  "no-restricted-imports": ["error", { patterns: [{ group: banned, message: why }] }],
});

const TEST_FILES = ["**/*.test.ts", "**/*.test.tsx", "**/testing/**"];

/**
 * Signing (ADR-0019): only the confirmation broker issues authorizations, and only the keystore
 * signs with a raw key. Aliases and re-exports are caught too (an import is matched by its source).
 * `write-paths.test.ts` checks the same from the source text.
 */
const SIGNING = [
  {
    regex: "(^|/)authorization$",
    importNames: ["issueAuthorization"],
    allowedIn: "apps/runner/src/tx/confirmations.ts",
    message: "Only the confirmation broker issues authorizations (ADR-0019).",
  },
  {
    regex: "(^|/)sign-transaction$",
    importNames: ["signWithKey"],
    allowedIn: "apps/runner/src/keystore/keystore.ts",
    message: "Only the keystore signs, after checking the authorization (ADR-0019).",
  },
  {
    regex: "(^|/)sign-solana$",
    importNames: ["ed25519SignWithKey"],
    allowedIn: "apps/runner/src/keystore/keystore.ts",
    message: "Only the keystore signs, after checking the authorization (ADR-0019, ADR-0022).",
  },
];
const RUNNER_WHY = "The runner is a headless Node service.";

/**
 * The runner's import rules: its package boundary, and the signing rules except the one `allowed`
 * file's (`"*"`: none of them, for tests).
 * @param {string | undefined} allowed
 * @returns {import("eslint").Linter.RulesRecord}
 */
const runnerImports = (allowed) => ({
  "no-restricted-imports": [
    "error",
    {
      patterns: [
        { group: [...pkg("ui"), ...REACT], message: RUNNER_WHY },
        ...SIGNING.filter((rule) => allowed !== "*" && rule.allowedIn !== allowed).map(
          ({ regex, importNames, message }) => ({ regex, importNames, message }),
        ),
      ],
    },
  ],
});

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/coverage/**",
      "**/.turbo/**",
      "**/playwright-report/**",
      "**/test-results/**",
    ],
  },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ["apps/*/build.mjs", "apps/*/vite.config.ts"],
          defaultProject: "tsconfig.json",
        },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    linterOptions: { reportUnusedDisableDirectives: "error" },
    rules: {
      // Security: never execute strings as code (docs/SECURITY.md).
      "no-eval": "error",
      "no-new-func": "error",
      "@typescript-eslint/no-implied-eval": "error",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      eqeqeq: ["error", "always"],
      "no-console": ["error", { allow: ["warn", "error"] }],
    },
  },
  // Plain JS config files: no type-aware rules.
  {
    files: ["**/*.js", "**/*.mjs"],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { globals: globals.node },
  },
  // Package boundaries.
  ...BOUNDARIES.flatMap(({ dir, banned, nodeInTests = false, why }) => [
    { files: [`${dir}/src/**/*.{ts,tsx}`], rules: restrict(banned, why) },
    ...(nodeInTests
      ? [
          {
            files: TEST_FILES.map((g) => `${dir}/src/${g}`),
            rules: restrict(
              banned.filter((b) => !NODE_BUILTINS.includes(b)),
              why,
            ),
          },
        ]
      : []),
  ]),
  // The runner: its boundary, plus the signing rules (tests may mint and sign to test them).
  { files: ["apps/runner/src/**/*.{ts,tsx}"], rules: runnerImports(undefined) },
  ...SIGNING.map(({ allowedIn }) => ({ files: [allowedIn], rules: runnerImports(allowedIn) })),
  {
    files: TEST_FILES.map((g) => `apps/runner/src/${g}`),
    rules: runnerImports("*"),
  },
  // React (editor + ui).
  {
    files: ["apps/editor/src/**/*.{ts,tsx}", "packages/ui/src/**/*.{ts,tsx}"],
    extends: [reactHooks.configs.flat["recommended-latest"], reactRefresh.configs.vite],
    languageOptions: { globals: globals.browser },
  },
  // Tests may be a little looser.
  {
    files: TEST_FILES,
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/explicit-module-boundary-types": "off",
    },
  },
  prettier,
);
