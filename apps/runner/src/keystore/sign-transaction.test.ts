import { hexToBytes, parseEther, parseTransaction, recoverTransactionAddress } from "viem";
import { privateKeyToAddress, signTransaction } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { signWithKey, type UnsignedTransaction } from "./sign-transaction";

// Anvil's first well-known test key (public; never holds real funds).
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";

const TX: UnsignedTransaction = {
  type: "eip1559",
  chainId: 31337,
  nonce: 7,
  to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  value: parseEther("0.25"),
  gas: 21_000n,
  maxFeePerGas: 3_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
  data: "0x",
};

describe("signing with a key held in bytes", () => {
  it("produces exactly what viem's own signer produces", async () => {
    const ours = signWithKey(hexToBytes(TEST_KEY), TX);
    expect(ours).toBe(await signTransaction({ privateKey: TEST_KEY, transaction: TX }));
  });

  it("is recoverable to the key's address, with the fields unchanged", async () => {
    const key = hexToBytes(TEST_KEY);
    const signed = signWithKey(key, { ...TX, data: "0xa9059cbb", nonce: 0 });
    expect(await recoverTransactionAddress({ serializedTransaction: signed })).toBe(
      privateKeyToAddress(TEST_KEY),
    );
    expect(parseTransaction(signed)).toMatchObject({
      chainId: 31337,
      nonce: 0,
      data: "0xa9059cbb",
    });
  });
});
