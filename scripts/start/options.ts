import { FORK_NAMES, parseForkNames } from "./forks";

/** What `pnpm start` launches besides the runner and the editor. */
export interface StartOptions {
  /** Local EVM chains: forks by network name, or just "plain" for an empty chain. */
  readonly forks: readonly string[];
  /** A local Solana chain (Surfpool): a fork of mainnet state, an empty chain, or none. */
  readonly solana: "fork" | "plain" | undefined;
  /** Open the browser once everything is healthy. */
  readonly open: boolean;
}

export const START_USAGE = `Usage: pnpm start [--fork [networks]|plain] [--solana [plain]] [--no-open]

  --fork          also start anvil forking Base. Or name one or several networks, separated by
                  commas, e.g. --fork arbitrum,bnb (${FORK_NAMES.join(", ")})
  --fork plain    also start an empty anvil chain
  --solana        also start Surfpool forking Solana mainnet state (:8899)
  --solana plain  also start an empty, offline Surfpool chain
  --no-open       do not open the browser`;

/** Parses `pnpm start` arguments. Throws an Error with a readable message on bad input. */
export function parseStartArgs(argv: readonly string[]): StartOptions {
  let forks: StartOptions["forks"] = [];
  let solana: StartOptions["solana"];
  let open = true;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      continue;
    }
    if (arg === "--no-open") {
      open = false;
    } else if (arg === "--fork") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) {
        forks = ["base"];
      } else {
        forks = parseForkNames([value]);
        i += 1;
      }
    } else if (arg === "--solana") {
      if (argv[i + 1] === "plain") {
        solana = "plain";
        i += 1;
      } else {
        solana = "fork";
      }
    } else if (arg === "--help" || arg === "-h") {
      throw new Error(START_USAGE);
    } else {
      throw new Error(`Unknown option "${String(arg)}".\n\n${START_USAGE}`);
    }
  }
  return { forks, solana, open };
}
