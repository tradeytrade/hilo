import { parseAbi, serializeTransaction, type Address, type Hex, type PublicClient } from "viem";
import { chargesDataFee } from "./rpc-config";

/**
 * The OP Stack charges for publishing each transaction to Ethereum, on top of gas. Its predeployed
 * GasPriceOracle prices it. Source: https://docs.optimism.io/stack/transactions/fees and
 * https://docs.optimism.io/superchain/addresses (the same predeploy on every OP Stack network).
 */
const GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000F";
const oracleAbi = parseAbi(["function getL1Fee(bytes data) view returns (uint256)"]);

export interface DataFeeRequest {
  readonly chainId: number;
  readonly to: Address | null;
  readonly data: Hex;
  readonly value: bigint;
  readonly gas: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

/**
 * The most a transaction should pay for its data, or 0 on networks without that fee. The
 * transaction cannot cap it and Ethereum's price moves between now and its block, so this is the
 * current price plus half.
 */
export async function maxDataFee(
  key: string,
  client: PublicClient,
  request: DataFeeRequest,
): Promise<bigint> {
  if (!chargesDataFee(key)) {
    return 0n;
  }
  const { to, ...rest } = request;
  // The nonce is chosen when signing; a large one makes the size no smaller than the real one.
  const nonce = 0xffff;
  const fee = await client.readContract({
    address: GAS_PRICE_ORACLE,
    abi: oracleAbi,
    functionName: "getL1Fee",
    args: [
      serializeTransaction({ type: "eip1559", nonce, ...rest, ...(to === null ? {} : { to }) }),
    ],
  });
  return (fee * 3n) / 2n;
}

/** What a mined transaction paid for its data: the OP Stack adds `l1Fee` to its receipts. */
export function paidDataFee(receipt: object): bigint {
  if (!("l1Fee" in receipt)) {
    return 0n;
  }
  const { l1Fee } = receipt;
  return typeof l1Fee === "bigint" ? l1Fee : typeof l1Fee === "string" ? BigInt(l1Fee) : 0n;
}
