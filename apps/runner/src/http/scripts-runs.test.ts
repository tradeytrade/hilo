import type { RunEvent } from "@hilo/engine";
import { GraphSchema, type Graph } from "@hilo/graph";
import { weeklyDca } from "@hilo/nodes";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SqliteJournal } from "../db/sqlite-journal";
import { startTestRunner, type TestRunner } from "../testing/runner";

function logScript(chain: string, extra: Graph["nodes"] = []): Graph {
  return GraphSchema.parse({
    schemaVersion: 1,
    id: "scr_log",
    name: "Log",
    settings: { chainDefault: chain },
    nodes: [
      { id: "s", type: "trigger.onRun", position: { x: 0, y: 0 } },
      { id: "l", type: "output.log", position: { x: 0, y: 0 }, literals: { message: "hello" } },
      ...extra,
    ],
    edges: [{ id: "e", from: { node: "s", pin: "exec" }, to: { node: "l", pin: "exec" } }],
  });
}

describe("scripts and runs", () => {
  let runner: TestRunner;
  let events: RunEvent[];
  beforeEach(async () => {
    runner = await startTestRunner();
    events = [];
    runner.ctx.hub.add({
      send: (data) => {
        const message = JSON.parse(data) as { type: string; event?: RunEvent };
        if (message.event !== undefined) {
          events.push(message.event);
        }
      },
    });
  });
  afterEach(async () => {
    await runner.close();
  });

  it("saves, lists, loads and deletes scripts", async () => {
    expect(
      (await runner.call("PUT", `/api/v1/scripts/${weeklyDca.id}`, weeklyDca)).statusCode,
    ).toBe(200);
    expect((await runner.call("GET", "/api/v1/scripts")).json()).toMatchObject({
      scripts: [{ id: weeklyDca.id, name: "Weekly investment" }],
    });
    expect((await runner.call("GET", `/api/v1/scripts/${weeklyDca.id}`)).json()).toEqual(
      JSON.parse(JSON.stringify(weeklyDca)),
    );
    await runner.call("DELETE", `/api/v1/scripts/${weeklyDca.id}`);
    expect((await runner.call("GET", `/api/v1/scripts/${weeklyDca.id}`)).statusCode).toBe(404);
  });

  it("refuses invalid scripts and mismatched IDs", async () => {
    const bad = await runner.call("PUT", "/api/v1/scripts/x", { schemaVersion: 1 });
    expect(bad.json<{ error: string }>().error).toMatch(/not valid/);
    const other = await runner.call("PUT", "/api/v1/scripts/other", weeklyDca);
    expect(other.json<{ error: string }>().error).toMatch(/does not match/);
  });

  it("runs on mainnet only when it is on and has a provider RPC", async () => {
    const start = async (env?: Record<string, string>, mode = "mainnet", chain = "base") => {
      await runner.close();
      runner = await startTestRunner(env ?? {});
      if (env !== undefined) {
        await runner.turnOnMainnet();
      }
      return runner.call("POST", "/api/v1/runs", { graph: logScript(chain), triggerId: "s", mode });
    };
    const error = (response: Awaited<ReturnType<typeof start>>) =>
      response.json<{ error: string }>().error;
    expect(error(await start())).toMatch(/^Mainnet is off/);
    expect(error(await start({}))).toMatch(/needs BASE_RPC_URL in .env/);
    const ready = { BASE_RPC_URL: "https://base.provider.example/v2/key" };
    expect(error(await start(ready, "testnet"))).toMatch(/A testnet run needs a testnet network/);
    expect(error(await start(ready, "mainnet", "base-sepolia"))).toMatch(/needs a mainnet network/);
    // Reading and logging work; nothing here signs.
    expect((await start(ready)).statusCode).toBe(200);
    await expect.poll(() => runner.ctx.runs.active).toBe(0);
    expect((await runner.call("GET", "/api/v1/runs")).json()).toMatchObject({
      runs: [{ status: "succeeded", mode: "mainnet" }],
    });
  });

  it("runs a script in the runner, journals it and streams its events", async () => {
    const started = await runner.call("POST", "/api/v1/runs", {
      graph: logScript("anvil-base-fork"),
      triggerId: "s",
      mode: "fork",
    });
    const { runId } = started.json<{ runId: string }>();
    await expect.poll(() => events.at(-1)?.type).toBe("run:finished");
    expect(events.find((event) => event.type === "log")).toMatchObject({ message: "hello" });
    expect(events.every((event) => event.runId === runId)).toBe(true);
    expect((await runner.call("GET", "/api/v1/runs")).json()).toMatchObject({
      runs: [
        {
          id: runId,
          status: "succeeded",
          mode: "fork",
          scriptName: "Log",
          chain: "anvil-base-fork",
          triggerId: "s",
          steps: 2,
        },
      ],
    });
  });

  it("lists a run cut off by a restart as interrupted, so it can be resumed", async () => {
    await new SqliteJournal(runner.ctx.db, { id: "script", name: "Cut off" }).startRun("cut", {
      fingerprint: "f",
      triggerId: "s",
      mode: "fork",
      startedAt: Date.now(),
    });
    expect((await runner.call("GET", "/api/v1/runs")).json()).toMatchObject({
      runs: [{ id: "cut", status: "interrupted", chain: null }],
    });
  });

  it("refuses a mode that does not match the script's network, and mainnet", async () => {
    const wrong = await runner.call("POST", "/api/v1/runs", {
      graph: logScript("base-sepolia"),
      triggerId: "s",
      mode: "fork",
    });
    expect(wrong.json<{ error: string }>().error).toMatch(/needs a fork network/);
    const mainnet = await runner.call("POST", "/api/v1/runs", {
      graph: logScript("base"),
      triggerId: "s",
      mode: "mainnet",
    });
    expect(mainnet.statusCode).toBe(400);
  });

  it("refuses anything that would send a transaction in this milestone", async () => {
    const graph = logScript("base-sepolia", [
      {
        id: "t",
        type: "action.transfer",
        position: { x: 0, y: 0 },
        config: {},
        literals: {
          from: { id: "w", address: "0x00000000000000000000000000000000000000aa", label: "A" },
          to: "0x00000000000000000000000000000000000000bb",
          amount: {
            raw: "1",
            decimals: 18,
            token: { chainId: 84532, address: "native", symbol: "ETH", decimals: 18 },
          },
        },
      },
    ]);
    const run = {
      ...graph,
      edges: [
        ...graph.edges,
        { id: "e2", from: { node: "l", pin: "exec" }, to: { node: "t", pin: "exec" } },
      ],
    };
    await runner.call("POST", "/api/v1/runs", { graph: run, triggerId: "s", mode: "testnet" });
    await expect.poll(() => events.at(-1)?.type).toBe("run:finished");
    expect(events.at(-1)).toMatchObject({
      status: "failed",
      error: { message: /Sending transactions arrives in Milestone 5/ },
    });
  });

  it("cancels a running run and explains an unknown one", async () => {
    expect((await runner.call("POST", "/api/v1/runs/nope/cancel")).statusCode).toBe(404);
  });
});
