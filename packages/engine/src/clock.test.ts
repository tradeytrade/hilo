import { describe, expect, it } from "vitest";
import { SimulatedClock, SystemClock, raceAbort, throwIfAborted } from "./clock";
import { createRegistry } from "./define-node";
import { testNodes } from "./testing/harness";

describe("SystemClock", () => {
  const clock = new SystemClock();

  it("sleeps in real time", async () => {
    const before = clock.now();
    await clock.sleep(15, new AbortController().signal);
    expect(clock.now() - before).toBeGreaterThanOrEqual(10);
  });

  it("wakes with the reason when aborted, before or during the sleep", async () => {
    const controller = new AbortController();
    const sleeping = clock.sleep(60_000, controller.signal);
    controller.abort(new Error("enough"));
    await expect(sleeping).rejects.toThrow("enough");
    await expect(clock.sleep(60_000, controller.signal)).rejects.toThrow("enough");
  });
});

describe("SimulatedClock", () => {
  it("jumps instead of waiting", async () => {
    const clock = new SimulatedClock(1_000);
    await clock.sleep(86_400_000, new AbortController().signal);
    expect(clock.now()).toBe(86_401_000);
  });
});

describe("abort helpers", () => {
  it("always reject with an Error", async () => {
    const controller = new AbortController();
    controller.abort("text");
    expect(() => {
      throwIfAborted(controller.signal);
    }).toThrow("Aborted.");
    await expect(raceAbort(Promise.resolve(1), controller.signal)).rejects.toThrow("Aborted.");
  });
});

describe("createRegistry", () => {
  it("rejects duplicate types", () => {
    expect(() => createRegistry([...testNodes(), ...testNodes()])).toThrow(/same type/);
    expect(createRegistry(testNodes()).all().length).toBeGreaterThan(5);
  });
});
