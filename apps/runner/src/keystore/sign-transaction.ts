import { secp256k1 } from "@noble/curves/secp256k1.js";
import {
  bytesToHex,
  keccak256,
  serializeTransaction,
  type TransactionSerializableEIP1559,
  type TransactionSerializedEIP1559,
} from "viem";

/** What Hilo signs: EIP-1559 transactions only, always with an explicit chain ID. */
export type UnsignedTransaction = TransactionSerializableEIP1559 & {
  readonly chainId: number;
  readonly nonce: number;
};

/**
 * Signs with a private key held in bytes (which the caller wipes), never as a string: viem's own
 * helper takes the key as hex text, which JavaScript cannot erase. Deterministic (RFC 6979), low-S.
 */
export function signWithKey(
  privateKey: Uint8Array,
  transaction: UnsignedTransaction,
): TransactionSerializedEIP1559 {
  const hash = keccak256(serializeTransaction(transaction), "bytes");
  // "recovered": the recovery bit first, then r and s (32 bytes each).
  const signature = secp256k1.sign(hash, privateKey, {
    prehash: false,
    lowS: true,
    format: "recovered",
  });
  const recovery = signature[0];
  if (recovery !== 0 && recovery !== 1) {
    throw new Error("Unexpected signature recovery bit.");
  }
  return serializeTransaction(transaction, {
    r: bytesToHex(signature.slice(1, 33)),
    s: bytesToHex(signature.slice(33, 65)),
    yParity: recovery,
  });
}
