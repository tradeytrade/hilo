import { describe, expect, it } from "vitest";
import { checkRunnerHealth } from "./runner-health";

function fakeFetch(response: Response | Error): typeof fetch {
  return () => (response instanceof Error ? Promise.reject(response) : Promise.resolve(response));
}

describe("checkRunnerHealth", () => {
  it("returns online with the parsed health payload", async () => {
    const body = { status: "ok", version: "1.2.3", mainnetEnabled: false };
    const status = await checkRunnerHealth(fakeFetch(Response.json(body)));
    expect(status).toEqual({ state: "online", health: body });
  });

  it("reports HTTP errors as offline", async () => {
    const status = await checkRunnerHealth(fakeFetch(new Response("nope", { status: 418 })));
    expect(status).toEqual({ state: "offline", reason: "Runner answered HTTP 418." });
  });

  it("explains how to start the runner when the proxy finds nothing", async () => {
    const status = await checkRunnerHealth(fakeFetch(new Response("", { status: 502 })));
    expect(status.state === "offline" ? status.reason : "").toMatch(/Start Hilo with `pnpm start`/);
  });

  it("rejects unexpected payloads", async () => {
    const status = await checkRunnerHealth(fakeFetch(Response.json({ status: "ok" })));
    expect(status.state).toBe("offline");
  });

  it("never throws when the runner is unreachable", async () => {
    const status = await checkRunnerHealth(fakeFetch(new TypeError("fetch failed")));
    expect(status.state).toBe("offline");
    expect(status.state === "offline" ? status.reason : "").toMatch(/not reachable/);
  });
});
