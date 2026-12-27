import { mnemonicToSeedSync } from "@scure/bip39";
import { createWalletClient, http } from "viem";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startAnvil, type AnvilInstance } from "@hilo/chain/testing";
import { HdWallets } from "./derivation";

const TEST_MNEMONIC = "test test test test test test test test test test test junk";

describe("derivation against anvil (an independent implementation)", () => {
  let anvil: AnvilInstance;

  beforeAll(async () => {
    // Anvil derives its default accounts from the same mnemonic and path, in Rust.
    anvil = await startAnvil();
  });

  afterAll(async () => {
    await anvil.stop();
  });

  it("produces the same ten addresses as anvil", async () => {
    const client = createWalletClient({ transport: http(anvil.rpcUrl) });
    const fromAnvil = await client.getAddresses();
    const wallets = new HdWallets(mnemonicToSeedSync(TEST_MNEMONIC));
    expect(fromAnvil).toHaveLength(10);
    expect(fromAnvil.map((_, i) => wallets.address(i).toLowerCase())).toEqual(
      fromAnvil.map((address) => address.toLowerCase()),
    );
  });
});
