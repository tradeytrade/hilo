import { HDKey } from "@scure/bip32";
import { entropyToMnemonic, mnemonicToSeedSync, validateMnemonic } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english.js";
import { bytesToHex, hexToBytes } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import { describe, expect, it } from "vitest";
import { HdWallets, MAX_INDEX } from "./derivation";
import bip32 from "./vectors/bip32-vectors.json";
import bip39 from "./vectors/bip39-vectors.json";

/** The default mnemonic of Hardhat and Anvil, published in both projects' documentation. */
const TEST_MNEMONIC = "test test test test test test test test test test test junk";

describe("BIP-39 official vectors (trezor/python-mnemonic)", () => {
  it.each(bip39.english.map((row, i) => [i, ...row] as const))(
    "vector %i",
    (_, entropy, mnemonic, seed, xprv) => {
      expect(entropyToMnemonic(hexToBytes(`0x${entropy}`), wordlist)).toBe(mnemonic);
      expect(validateMnemonic(mnemonic, wordlist)).toBe(true);
      expect(bytesToHex(mnemonicToSeedSync(mnemonic, bip39.passphrase))).toBe(`0x${seed}`);
      expect(HDKey.fromMasterSeed(hexToBytes(`0x${seed}`)).privateExtendedKey).toBe(xprv);
    },
  );

  it("rejects a mnemonic with a wrong checksum", () => {
    const words = bip39.english[0]?.[1]?.split(" ") ?? [];
    words[words.length - 1] = "zoo";
    expect(validateMnemonic(words.join(" "), wordlist)).toBe(false);
  });
});

describe("BIP-32 official vectors (bitcoin/bips)", () => {
  const derivable = bip32.vectors.filter((vector) => vector.seed !== "");
  it.each(
    derivable.flatMap((vector) =>
      vector.chains.map((chain) => [vector.vector, chain.path, vector.seed, chain] as const),
    ),
  )("vector %i %s", (_, path, seed, chain) => {
    const node = HDKey.fromMasterSeed(hexToBytes(`0x${seed}`)).derive(path);
    expect(node.privateExtendedKey).toBe(chain.xprv);
    expect(node.publicExtendedKey).toBe(chain.xpub);
  });

  it.each(bip32.vectors.find((vector) => vector.vector === 5)?.invalid ?? [])(
    "rejects an invalid extended key: $reason",
    ({ key }) => {
      expect(() => HDKey.fromExtendedKey(key)).toThrow();
    },
  );
});

describe("Hilo's derivation path", () => {
  const seed = mnemonicToSeedSync(TEST_MNEMONIC);
  const wallets = new HdWallets(seed);

  it("gives the published first address of the test mnemonic", () => {
    // Account #0 of Hardhat and Anvil; the integration test checks all ten against anvil itself.
    expect(wallets.address(0)).toBe("0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266");
  });

  it("matches the address of each private key", () => {
    for (const index of [0, 1, 7]) {
      const expected = wallets.withPrivateKey(index, (key) => privateKeyToAddress(bytesToHex(key)));
      expect(wallets.address(index)).toBe(expected);
    }
  });

  it("wipes the private key after use", () => {
    let seen: Uint8Array | undefined;
    wallets.withPrivateKey(2, (key) => {
      seen = key;
    });
    expect(seen?.every((byte) => byte === 0)).toBe(true);
  });

  it.each([-1, 1.5, MAX_INDEX + 1])("rejects index %d", (index) => {
    expect(() => wallets.address(index)).toThrow(/whole number/);
  });

  it("refuses to work after wiping", () => {
    const other = new HdWallets(seed);
    other.wipe();
    expect(() => other.address(0)).toThrow(/locked/);
  });
});
