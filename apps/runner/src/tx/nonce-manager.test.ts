import { describe, expect, it } from "vitest";
import { NonceManager } from "./nonce-manager";

const WALLET = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

describe("the nonce manager", () => {
  it("hands out one nonce at a time per wallet, even when asked all at once", async () => {
    // The RPC lags: it still says 0 while Hilo has already signed more.
    let highest: number | undefined;
    const nonces = new NonceManager(
      () => Promise.resolve(0),
      () => highest,
    );
    const taken = await Promise.all(
      Array.from({ length: 10 }, () =>
        nonces.withNext("anvil-base-fork", 31337, WALLET, async (nonce) => {
          await new Promise((resolve) => setTimeout(resolve, 1));
          highest = nonce;
          return nonce;
        }),
      ),
    );
    expect(taken).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("follows the network when it is ahead (sent from elsewhere)", async () => {
    const nonces = new NonceManager(
      () => Promise.resolve(12),
      () => 3,
    );
    expect(
      await nonces.withNext("anvil-base-fork", 31337, WALLET, (nonce) => Promise.resolve(nonce)),
    ).toBe(12);
  });

  it("keeps going after a failure, and keeps wallets and chains apart", async () => {
    const nonces = new NonceManager(
      () => Promise.resolve(0),
      () => undefined,
    );
    const order: string[] = [];
    const failing = nonces.withNext("anvil-base-fork", 31337, WALLET, () => {
      order.push("first");
      return Promise.reject(new Error("refused"));
    });
    const next = nonces.withNext("anvil-base-fork", 31337, WALLET, () => {
      order.push("second");
      return Promise.resolve("ok");
    });
    await expect(failing).rejects.toThrow("refused");
    await expect(next).resolves.toBe("ok");
    expect(order).toEqual(["first", "second"]);

    let release = (): void => undefined;
    const blocked = nonces.exclusive(
      31337,
      WALLET,
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    await expect(
      nonces.exclusive(84532, WALLET, () => Promise.resolve("other chain")),
    ).resolves.toBe("other chain");
    release();
    await blocked;
  });
});
