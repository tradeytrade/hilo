import { V3_DEXES, swapRouter02Abi } from "@hilo/chain";
import type { ChainKey } from "@hilo/graph";
import { decodeFunctionData, erc20Abi, getAddress, type Address, type Hex } from "viem";
import type { WriteIntent } from "../tx/pipeline";
import type { Spend } from "../tx/tx-store";

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** SwapRouter02's placeholder for "the router itself", used before unwrapping WETH. */
const ROUTER_ITSELF = "0x0000000000000000000000000000000000000002";

/** What decides over the parts of a transaction, once they are decoded: a grant, or a rule. */
export interface EvmScope {
  /** The wallet: what a swap brings must arrive there. */
  readonly address: Address;
  readonly chainKey: string;
  /** The router of the network's exchange, if swaps are allowed. */
  readonly router: Address | undefined;
  readonly allows: (recipient: Address) => boolean;
  /** Why an approval is refused, or undefined. */
  readonly approvalRefusal: (
    spender: Address,
    token: Address,
    amount: bigint,
  ) => string | undefined;
  /** Told which token a swap brings: `native`, or its address. */
  readonly buys?: (token: string) => void;
}

/** Why an EVM grant does not cover what a transaction does, or undefined if it does. */
export function evmTargetRefusal(
  grant: EvmScope,
  intent: WriteIntent,
  spends: readonly Spend[],
): string | undefined {
  switch (intent.purpose) {
    case "transfer": {
      if (intent.data === "0x") {
        return grant.allows(intent.to) ? undefined : `${intent.to} is not an allowed recipient.`;
      }
      const call = decode(intent);
      if (call?.functionName !== "transfer") {
        return "This transfer calls something other than an ERC-20 transfer.";
      }
      if (!grant.allows(call.args[0])) {
        return `${call.args[0]} is not an allowed recipient.`;
      }
      // The amount encoded must be the amount counted against the budget.
      const counted = spends.find((spend) => same(spend.token, intent.to));
      return counted?.amount === call.args[1]
        ? undefined
        : "The transfer's encoded amount differs from what it declares.";
    }
    case "approve": {
      const call = decode(intent);
      if (call?.functionName !== "approve") {
        return "This is not an ERC-20 approval.";
      }
      return grant.approvalRefusal(call.args[0], intent.to, call.args[1]);
    }
    case "swap":
      if (grant.router === undefined || !same(intent.to, grant.router)) {
        return "Swaps are not allowed by this grant.";
      }
      return swapRefusal(grant, intent, spends);
    default:
      return `A ${intent.purpose} is not something a schedule can do.`;
  }
}

function decode(intent: WriteIntent) {
  try {
    const call = decodeFunctionData({ abi: erc20Abi, data: intent.data });
    if (call.functionName === "transfer" || call.functionName === "approve") {
      return {
        functionName: call.functionName,
        args: [getAddress(call.args[0]), call.args[1]] as const,
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Checks a SwapRouter02 call the way `buildSwap` makes it: `multicall(deadline, [exactInputSingle,
 * unwrapWETH9?])`. What comes out must reach the grant's wallet, and what goes in must be what the
 * transaction declares (the value for the native coin, otherwise its token spend).
 */
function swapRefusal(
  grant: EvmScope,
  intent: WriteIntent,
  spends: readonly Spend[],
): string | undefined {
  let inner: readonly Hex[];
  try {
    const outer = decodeFunctionData({ abi: swapRouter02Abi, data: intent.data });
    if (outer.functionName !== "multicall") {
      return "This swap is not a call the grant knows.";
    }
    inner = outer.args[1];
  } catch {
    return "This swap is not a call the grant knows.";
  }
  let swap:
    { recipient: Address; tokenIn: Address; tokenOut: Address; amountIn: bigint } | undefined;
  let unwrapTo: Address | undefined;
  for (const data of inner) {
    let call;
    try {
      call = decodeFunctionData({ abi: swapRouter02Abi, data });
    } catch {
      return "This swap makes a call the grant does not know.";
    }
    if (call.functionName === "exactInputSingle" && swap === undefined) {
      const [params] = call.args;
      const { recipient, tokenIn, tokenOut, amountIn } = params;
      swap = { recipient, tokenIn, tokenOut, amountIn };
    } else if (call.functionName === "unwrapWETH9" && unwrapTo === undefined) {
      unwrapTo = call.args[1];
    } else {
      return "This swap makes a call the grant does not allow.";
    }
  }
  if (swap === undefined) {
    return "This swap does not swap.";
  }
  const unwraps = same(swap.recipient, ROUTER_ITSELF);
  const wrapped = V3_DEXES[grant.chainKey as ChainKey]?.wrappedNative;
  grant.buys?.(
    unwraps && wrapped !== undefined && same(swap.tokenOut, wrapped) ? "native" : swap.tokenOut,
  );
  const receiver = unwraps ? unwrapTo : swap.recipient;
  if (receiver === undefined || !same(receiver, grant.address)) {
    return "This swap pays out to someone other than the grant's wallet.";
  }
  if (intent.value > 0n) {
    return swap.amountIn === intent.value
      ? undefined
      : "The swap's amount differs from what it sends.";
  }
  const spend = spends.find((candidate) => same(candidate.token, swap.tokenIn));
  return spend?.amount === swap.amountIn
    ? undefined
    : "The swap's amount differs from what it declares.";
}
