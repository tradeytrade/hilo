// Bundles the runner and the internal TypeScript-source workspace packages (@hilo/*) into
// dist/main.js. Every other bare import (fastify, viem, ...) stays external and is resolved from
// node_modules at runtime, which keeps native modules such as better-sqlite3 working.
//
// So every package a bundled @hilo/* package imports must also be a dependency of the runner:
// the build checks each one resolves from here, and fails if not.
import { build } from "esbuild";

/**
 * Pure JavaScript bundled anyway, for startup: Node loads a package file by file, and viem's
 * entry points (viem/chains above all) would load over a thousand of them. Bundled, esbuild keeps
 * only what Hilo uses.
 */
const BUNDLED = /^(viem|ox|abitype)(\/|$)/;

/** Third-party imports left for node_modules, to check they resolve from the runner. */
const externals = new Set();

/** @type {import("esbuild").Plugin} */
const externalizeThirdParty = {
  name: "externalize-third-party",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^[^./]/ }, (args) => {
      if (
        args.path.startsWith("@hilo/") ||
        BUNDLED.test(args.path) ||
        // What bundled third-party code imports is bundled too, at the version it asked for.
        args.importer.includes("node_modules") ||
        args.kind === "entry-point"
      ) {
        return undefined;
      }
      if (!args.path.startsWith("node:")) {
        externals.add(args.path);
      }
      return { path: args.path, external: true };
    });
  },
};

await build({
  entryPoints: ["src/main.ts"],
  outfile: "dist/main.js",
  bundle: true,
  platform: "node",
  target: "node26",
  format: "esm",
  sourcemap: true,
  plugins: [externalizeThirdParty],
  logLevel: "info",
});

const missing = [...externals].filter((specifier) => {
  try {
    import.meta.resolve(specifier);
    return false;
  } catch {
    return true;
  }
});
if (missing.length > 0) {
  process.stderr.write(
    `dist/main.js imports what the runner cannot find: ${missing.join(", ")}.\n` +
      "Add each to apps/runner/package.json (the version its @hilo package uses), then pnpm install.\n",
  );
  process.exit(1);
}
