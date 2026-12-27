import { ed25519 } from "@noble/curves/ed25519.js";
import { decodeBase58, encodeBase58 } from "@hilo/graph";
import { mnemonicToSeedSync } from "@scure/bip39";
import { derivePath } from "ed25519-hd-key";
import { HARDENED_OFFSET, HDKey } from "micro-key-producer/slip10.js";
import { bytesToHex, hexToBytes } from "viem";
import { describe, expect, it, vi } from "vitest";
import { MAX_INDEX } from "./derivation";
import { SolanaHdWallets } from "./solana-derivation";
import cookbook from "./vectors/solana-cookbook-vectors.json";
import slip10 from "./vectors/slip10-ed25519-vectors.json";

const hex = (bytes: Uint8Array): string => bytesToHex(bytes).slice(2);

/** Derives `path` (all hardened, as SLIP-0010 ed25519 requires) one level at a time. */
function deriveSteps(seed: Uint8Array, path: string): HDKey {
  let node = HDKey.fromMasterSeed(seed);
  for (const part of path.split("/").slice(1)) {
    node = node.deriveChild(Number(part.replace("'", "")) + HARDENED_OFFSET);
  }
  return node;
}

describe("SLIP-0010 ed25519 official vectors (satoshilabs/slips)", () => {
  it.each(
    slip10.vectors.flatMap((vector) =>
      vector.chains.map((chain) => [vector.vector, chain.path, vector.seed, chain] as const),
    ),
  )("vector %i %s", (_, path, seed, chain) => {
    const node = deriveSteps(hexToBytes(`0x${seed}`), path);
    expect(hex(node.privateKey)).toBe(chain.private);
    expect(hex(node.chainCode)).toBe(chain.chainCode);
    expect(hex(node.publicKey)).toBe(chain.public);
    expect(node.parentFingerprintHex).toBe(chain.fingerprint);
  });
});

describe("Solana wallets", () => {
  const seed = (): Uint8Array => mnemonicToSeedSync(cookbook.mnemonic);

  it("derive the Solana cookbook's addresses, which Phantom and Solflare use", () => {
    const wallets = new SolanaHdWallets(seed());
    for (const { index, address } of cookbook.wallets) {
      expect(wallets.address(index)).toBe(address);
    }
    wallets.wipe();
  });

  it("agree with an independent implementation (ed25519-hd-key)", () => {
    const wallets = new SolanaHdWallets(seed());
    for (const index of [0, 1, 7, 42, 1000, MAX_INDEX]) {
      const { key } = derivePath(`m/44'/501'/${String(index)}'/0'`, hex(seed()));
      expect(wallets.address(index)).toBe(encodeBase58(ed25519.getPublicKey(key)));
    }
    wallets.wipe();
  });

  it("sign with the key of the address they report", () => {
    const wallets = new SolanaHdWallets(seed());
    const message = Uint8Array.from([1, 2, 3, 4]);
    const signature = wallets.withPrivateKey(3, (key) => ed25519.sign(message, key));
    const publicKey = decodeBase58(wallets.address(3));
    expect(publicKey).toBeDefined();
    expect(ed25519.verify(signature, message, publicKey ?? new Uint8Array())).toBe(true);
    wallets.wipe();
  });

  it("wipe every derived node after use, and refuse to work once wiped", () => {
    const nodes: HDKey[] = [];
    const fromSeed = HDKey.fromMasterSeed.bind(HDKey);
    // Called with the right `this` below.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const derive = HDKey.prototype.deriveChild;
    const spies = [
      vi.spyOn(HDKey, "fromMasterSeed").mockImplementation((bytes) => {
        const node = fromSeed(bytes);
        nodes.push(node);
        return node;
      }),
      vi.spyOn(HDKey.prototype, "deriveChild").mockImplementation(function (this: HDKey, index) {
        const node = derive.call(this, index);
        nodes.push(node);
        return node;
      }),
    ];
    const zero = (node: HDKey): boolean =>
      node.privateKey.every((byte) => byte === 0) && node.chainCode.every((byte) => byte === 0);
    try {
      const wallets = new SolanaHdWallets(seed());
      // Root, m/44' and m/44'/501': only the last is kept, until the wallets are wiped.
      expect(nodes).toHaveLength(3);
      expect(nodes.slice(0, 2).every(zero)).toBe(true);
      expect(zero(nodes[2]!)).toBe(false);
      let seen: Uint8Array | undefined;
      wallets.withPrivateKey(0, (key) => {
        seen = key;
      });
      // m/44'/501'/0' and m/44'/501'/0'/0' were derived for this use, and both are wiped.
      expect(nodes).toHaveLength(5);
      expect(nodes.slice(3).every(zero)).toBe(true);
      expect(seen?.every((byte) => byte === 0)).toBe(true);
      wallets.address(1);
      expect(nodes.slice(5).every(zero)).toBe(true);
      wallets.wipe();
      expect(nodes.every(zero)).toBe(true);
      expect(() => wallets.address(0)).toThrow(/locked/);
    } finally {
      spies.forEach((spy) => {
        spy.mockRestore();
      });
    }
  });

  it("reject indexes outside the hardened range", () => {
    const wallets = new SolanaHdWallets(seed());
    expect(() => wallets.address(-1)).toThrow(/whole number/);
    expect(() => wallets.address(MAX_INDEX + 1)).toThrow(/whole number/);
    expect(() => wallets.address(1.5)).toThrow(/whole number/);
    wallets.wipe();
  });
});
