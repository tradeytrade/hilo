import { describe, expect, expectTypeOf, it } from "vitest";
import { pin, type ExecKeys, type PinMap, type PinValues } from "./pins";
import type { AnyAddress, WalletRef } from "./values";

const capture = <M extends PinMap>(map: M): M => map;

describe("pin builders", () => {
  const map = capture({
    exec: pin.exec(),
    then: pin.exec({ label: "Then" }),
    count: pin.number({ defaultValue: 1 }),
    note: pin.string({ optional: true }),
    to: pin.wallet({ accepts: ["address"] }),
  });

  it("infers value types from the pin map", () => {
    expectTypeOf<PinValues<typeof map>>().toEqualTypeOf<{
      readonly count: number;
      readonly note: string | undefined;
      readonly to: WalletRef | AnyAddress;
    }>();
    expectTypeOf<ExecKeys<typeof map>>().toEqualTypeOf<"exec" | "then">();
  });

  it("builds plain pin objects", () => {
    expect(map.count).toEqual({
      type: "number",
      label: undefined,
      accepts: [],
      optional: false,
      defaultValue: 1,
    });
    expect(map.to.accepts).toEqual(["address"]);
    expect(map.then).toEqual({ type: "exec", label: "Then" });
  });
});
