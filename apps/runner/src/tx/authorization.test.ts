import { describe, expect, it } from "vitest";
import {
  consumeAuthorization,
  digestOf,
  issueAuthorization,
  type ApprovedFields,
} from "./authorization";

const FIELDS: ApprovedFields = {
  chainId: 31337,
  from: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
  to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8",
  value: 10n ** 17n,
  data: "0x",
  gas: 25_200n,
  maxFeePerGas: 3_000_000_000n,
  maxPriorityFeePerGas: 1_000_000_000n,
};

describe("signing authorizations", () => {
  it("changes its digest when any approved field changes", () => {
    const changed: ApprovedFields[] = [
      { ...FIELDS, chainId: 84532 },
      { ...FIELDS, from: FIELDS.to },
      { ...FIELDS, to: FIELDS.from },
      { ...FIELDS, value: FIELDS.value + 1n },
      { ...FIELDS, data: "0x00" },
      { ...FIELDS, gas: FIELDS.gas + 1n },
      { ...FIELDS, maxFeePerGas: FIELDS.maxFeePerGas + 1n },
      { ...FIELDS, maxPriorityFeePerGas: FIELDS.maxPriorityFeePerGas + 1n },
    ];
    const digests = new Set([FIELDS, ...changed].map(digestOf));
    expect(digests.size).toBe(changed.length + 1);
  });

  it("covers exactly the approved fields, once", () => {
    const authorization = issueAuthorization(digestOf(FIELDS), "confirm");
    expect(() => {
      consumeAuthorization(authorization, { ...FIELDS, value: FIELDS.value * 10n }, 0);
    }).toThrow(/differs from what was approved/);
    consumeAuthorization(authorization, FIELDS, 0);
    expect(() => {
      consumeAuthorization(authorization, FIELDS, 1);
    }).toThrow(/already used/);
  });

  it("binds a replacement to its nonce", () => {
    const authorization = issueAuthorization(digestOf(FIELDS), "confirm", 7);
    expect(() => {
      consumeAuthorization(authorization, FIELDS, 8);
    }).toThrow(/nonce differs/);
    consumeAuthorization(authorization, FIELDS, 7);
  });

  it("refuses anything Hilo did not issue, without calling it", () => {
    let called = false;
    const forged = {
      digest: digestOf(FIELDS),
      consume: () => {
        called = true;
      },
    };
    const lookalike = Object.create(
      Object.getPrototypeOf(issueAuthorization("x", "confirm")) as object,
    ) as unknown;
    for (const fake of [forged, lookalike, null, undefined, "token"]) {
      expect(() => {
        consumeAuthorization(fake, FIELDS, 0);
      }).toThrow(/not issued by Hilo/);
    }
    expect(called).toBe(false);
  });
});
