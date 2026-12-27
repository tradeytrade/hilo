import { describe, expect, it } from "vitest";
import type { Vaults } from "../keystore/vaults";
import { consumeAuthorization, digestOf, type ApprovedFields } from "./authorization";
import { ConfirmationBroker, type ConfirmationMessage } from "./confirmations";

const FIELDS: ApprovedFields = {
  chainId: 31337,
  from: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  value: 1n,
  data: "0x",
  gas: 21_000n,
  maxFeePerGas: 3n,
  maxPriorityFeePerGas: 1n,
};
const DIGEST = digestOf(FIELDS);

function broker(): { broker: ConfirmationBroker; messages: ConfirmationMessage[] } {
  const messages: ConfirmationMessage[] = [];
  const vault = (right: string) => ({
    verifyPassword: (password: string) =>
      password === right
        ? Promise.resolve()
        : Promise.reject(Object.assign(new Error("Wrong password."), { status: 401 })),
  });
  const vaults = {
    forChain: (chain: string) =>
      vault(chain === "base" ? "the mainnet password" : "the right password"),
  } as unknown as Vaults;
  return {
    broker: new ConfirmationBroker(vaults, (message) => messages.push(message)),
    messages,
  };
}

const request = (stepUp?: string, chain = "anvil-base-fork") => ({
  runId: "run-1",
  chain,
  title: "Send 1 wei",
  lines: [["To", FIELDS.to]] as const,
  digest: DIGEST,
  stepUp,
});

describe("confirmations", () => {
  it("issues an authorization for exactly what was shown, when approved", async () => {
    const { broker: b, messages } = broker();
    const waiting = b.authorize(request());
    const [shown] = b.list();
    expect(shown).toMatchObject({ title: "Send 1 wei", digest: DIGEST, stepUp: undefined });
    expect(messages[0]).toMatchObject({ type: "confirm", request: { id: shown?.id } });
    await b.decide(shown?.id ?? "", { approve: true, digest: DIGEST });
    const authorization = await waiting;
    expect(authorization?.level).toBe("confirm");
    consumeAuthorization(authorization, FIELDS, 0);
    expect(b.list()).toEqual([]);
    expect(messages.at(-1)).toMatchObject({
      type: "confirm-closed",
      id: shown?.id,
      outcome: "approved",
    });
  });

  it("asks for the password of the vault that signs: mainnet's never opens a test one", async () => {
    const { broker: b } = broker();
    for (const [chain, right, wrong] of [
      ["base", "the mainnet password", "the right password"],
      ["anvil-base-fork", "the right password", "the mainnet password"],
    ] as const) {
      const waiting = b.authorize(request("Above your limit.", chain));
      const id = b.list()[0]?.id ?? "";
      expect(b.list()[0]?.chain).toBe(chain);
      await expect(
        b.decide(id, { approve: true, digest: DIGEST, password: wrong, network: chain }),
      ).rejects.toMatchObject({ status: 401 });
      await b.decide(id, { approve: true, digest: DIGEST, password: right, network: chain });
      expect((await waiting)?.level).toBe("step-up");
    }
  });

  it("issues nothing when declined, and forgets the question", async () => {
    const { broker: b } = broker();
    const waiting = b.authorize(request());
    const id = b.list()[0]?.id ?? "";
    await b.decide(id, { approve: false });
    expect(await waiting).toBeUndefined();
    await expect(b.decide(id, { approve: true, digest: DIGEST })).rejects.toMatchObject({
      status: 404,
    });
  });

  it("refuses an approval of something else, and keeps the question open", async () => {
    const { broker: b } = broker();
    void b.authorize(request());
    const id = b.list()[0]?.id ?? "";
    await expect(b.decide(id, { approve: true, digest: "0".repeat(64) })).rejects.toMatchObject({
      status: 409,
    });
    await expect(b.decide(id, { approve: true })).rejects.toMatchObject({ status: 409 });
    expect(b.list()).toHaveLength(1);
  });

  it("needs the vault password for step-up; a wrong one leaves the question open", async () => {
    const { broker: b } = broker();
    const waiting = b.authorize(request("Above your limit per transaction."));
    const id = b.list()[0]?.id ?? "";
    await expect(b.decide(id, { approve: true, digest: DIGEST })).rejects.toMatchObject({
      status: 401,
    });
    await expect(
      b.decide(id, { approve: true, digest: DIGEST, password: "a guess" }),
    ).rejects.toThrow("Wrong password.");
    expect(b.list()).toHaveLength(1);
    await b.decide(id, { approve: true, digest: DIGEST, password: "the right password" });
    expect((await waiting)?.level).toBe("step-up");
  });

  it("closes the question when the run stops", async () => {
    const { broker: b, messages } = broker();
    const controller = new AbortController();
    const waiting = b.authorize({ ...request(), signal: controller.signal });
    controller.abort();
    expect(await waiting).toBeUndefined();
    expect(b.list()).toEqual([]);
    expect(messages.at(-1)).toMatchObject({ type: "confirm-closed", outcome: "stopped" });
  });

  it("asks plain questions whose answer can never sign anything", async () => {
    const { broker: b } = broker();
    const answer = b.ask({ runId: "run-1", title: "Continue?", lines: [] });
    const [shown] = b.list();
    expect(shown?.digest).not.toBe(DIGEST);
    await b.decide(shown?.id ?? "", { approve: true, digest: shown?.digest });
    expect(await answer).toBe(true);
  });
});
