import type { RunEvent } from "@hilo/engine";
import { GraphSchema, type Graph } from "@hilo/graph";
import { afterEach, describe, expect, it } from "vitest";
import { startTestRunner, type TestRunner } from "../testing/runner";
import type { Notifier } from "./telegram";

const script: Graph = GraphSchema.parse({
  schemaVersion: 1,
  id: "scr_notify",
  name: "Notify",
  settings: { chainDefault: "anvil-base-fork" },
  nodes: [
    { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
    { id: "n", type: "output.notify", position: { x: 0, y: 0 }, literals: { message: "done" } },
  ],
  edges: [{ id: "e", from: { node: "s", pin: "exec" }, to: { node: "n", pin: "exec" } }],
});

function fakeNotifier(configured: boolean, fail = false): Notifier & { sent: string[] } {
  const sent: string[] = [];
  return {
    configured,
    sent,
    send: (text) => {
      if (fail) {
        return Promise.reject(new Error("Telegram refused the message (chat not found)."));
      }
      sent.push(text);
      return Promise.resolve();
    },
  };
}

describe("Notify in the runner", () => {
  let runner: TestRunner | undefined;
  afterEach(async () => {
    await runner?.close();
    runner = undefined;
  });

  async function runWith(notifier: Notifier): Promise<{ runId: string; logs: string[] }> {
    runner = await startTestRunner({}, { notifier });
    const events: RunEvent[] = [];
    runner.ctx.hub.add({
      send: (data) => {
        const message = JSON.parse(data) as { type: string; event?: RunEvent };
        if (message.type === "run" && message.event !== undefined) {
          events.push(message.event);
        }
      },
    });
    const { runId } = (
      await runner.call("POST", "/api/v1/runs", { graph: script, triggerId: "s", mode: "fork" })
    ).json<{ runId: string }>();
    await expect.poll(() => events.at(-1)?.type).toBe("run:finished");
    expect(events.at(-1)).toMatchObject({ status: "succeeded" });
    return {
      runId,
      logs: events.flatMap((event) => (event.type === "log" ? [event.message] : [])),
    };
  }

  it("sends the message, once, and says so", async () => {
    const notifier = fakeNotifier(true);
    const { logs } = await runWith(notifier);
    expect(notifier.sent).toEqual(["done"]);
    expect(logs).toContain("Sent to Telegram: done");
  });

  it("warns, and still finishes the run, when Telegram is not set up or refuses", async () => {
    expect((await runWith(fakeNotifier(false))).logs.join("\n")).toMatch(
      /Not sent \(Telegram is not set up: add TELEGRAM_BOT_TOKEN .*\) Message: done/,
    );
    await runner?.close();
    runner = undefined;
    expect((await runWith(fakeNotifier(true, true))).logs).toContain(
      "Not sent: Telegram refused the message (chat not found).",
    );
  });

  it("reports whether Telegram is set up, and sends a test message", async () => {
    const notifier = fakeNotifier(true);
    runner = await startTestRunner({}, { notifier });
    expect((await runner.call("GET", "/api/v1/notify")).json()).toEqual({ telegram: true });
    expect((await runner.call("POST", "/api/v1/notify/test")).json()).toEqual({ sent: true });
    expect(notifier.sent).toEqual(["Hilo test message: notifications reach this chat."]);
    await runner.call("POST", "/api/v1/kill-switch");
    await expect.poll(() => notifier.sent.at(-1)).toMatch(/^Hilo: the kill switch is on\./);
  });

  it("explains a test message that cannot be sent", async () => {
    runner = await startTestRunner({}, { notifier: fakeNotifier(false) });
    const answer = await runner.call("POST", "/api/v1/notify/test");
    expect(answer.statusCode).toBe(400);
  });
});
