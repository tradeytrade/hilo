import { swapRouter02Abi } from "@hilo/chain";
import { exchangeOn } from "@hilo/graph";
import { decodeFunctionData, erc20Abi, getAddress, type Address, type Hex } from "viem";
import type { WriteIntent } from "../tx/pipeline";
import type { Spend } from "../tx/tx-store";
import type { EvmGrant } from "./grants";

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** SwapRouter02's placeholder for "the router itself", used before unwrapping WETH. */
const ROUTER_ITSELF = "0x0000000000000000000000000000000000000002";

/** Why an EVM grant does not cover what a transaction does, or undefined if it does. */
export function evmTargetRefusal(
  grant: EvmGrant,
  intent: WriteIntent,
  spends: readonly Spend[],
): string | undefined {
  const allowedRecipient = (to: Address): boolean =>
    grant.recipients.some((recipient) => same(recipient, to));
  switch (intent.purpose) {
    case "transfer": {
      if (intent.data === "0x") {
        return allowedRecipient(intent.to)
          ? undefined
          : `${intent.to} is not an allowed recipient.`;
      }
      const call = decode(intent);
      if (call?.functionName !== "transfer") {
        return "This transfer calls something other than an ERC-20 transfer.";
      }
      if (!allowedRecipient(call.args[0])) {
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
      if (grant.router === undefined || !same(call.args[0], grant.router)) {
        return `Approvals are allowed only to the ${exchangeOn(grant.chainKey) ?? "exchange"} router, for swaps.`;
      }
      const budget = grant.budgets.find((candidate) => same(candidate.token, intent.to));
      if (budget === undefined || call.args[1] > budget.perTx) {
        return "The approval is larger than the grant allows per transaction.";
      }
      return undefined;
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
  grant: EvmGrant,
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
  let swap: { recipient: Address; tokenIn: Address; amountIn: bigint } | undefined;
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
      swap = { recipient: params.recipient, tokenIn: params.tokenIn, amountIn: params.amountIn };
    } else if (call.functionName === "unwrapWETH9" && unwrapTo === undefined) {
      unwrapTo = call.args[1];
    } else {
      return "This swap makes a call the grant does not allow.";
    }
  }
  if (swap === undefined) {
    return "This swap does not swap.";
  }
  const receiver = same(swap.recipient, ROUTER_ITSELF) ? unwrapTo : swap.recipient;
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
