import { loadTestEnv } from "./scripts/test-env";

// The mainnet-fork tests skip without SOLANA_MAINNET_RPC_URL. Locally it lives in .env, which
// Vitest does not read; take that one setting from it (CI has no .env and passes its secret).
loadTestEnv(new URL(".env", import.meta.url), process.env);
