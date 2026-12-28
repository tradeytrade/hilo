import { checkRpcSettings, rpcProblemMessage } from "./scripts/rpc-check";
import { loadTestEnv } from "./scripts/test-env";

/** Runs once, before any integration test: an RPC of the wrong network stops the run here. */
export default async function setup(): Promise<void> {
  const env = { ...process.env };
  loadTestEnv(new URL(".env", import.meta.url), env);
  const { problems, warnings } = await checkRpcSettings(env);
  for (const warning of warnings) {
    console.warn(warning);
  }
  if (problems.length > 0) {
    throw new Error(rpcProblemMessage(problems));
  }
}
