import { createHash, createHmac } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import WebSocket from "ws";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertLoopbackHost, loadConfig } from "../config";
import { startTestRunner, TEST_PASSWORD, type TestRunner } from "../testing/runner";
import { LEGACY_TOKEN_FILE, SESSIONS_FILE, Sessions } from "./sessions";
import { listen, RUNNER_VERSION } from "./server";

describe("runner config", () => {
  it("defaults to 127.0.0.1:4317 with mainnet off and the editor dev origins", () => {
    expect(loadConfig({ HILO_DATA_DIR: "/x" })).toEqual({
      host: "127.0.0.1",
      port: 4317,
      mainnetEnabled: false,
      dataDir: "/x",
      autoLockMinutes: 15,
      editorOrigins: ["http://127.0.0.1:5173", "http://localhost:5173"],
    });
  });

  it.each(["0.0.0.0", "::", "192.168.1.10", "localhost", "example.com"])(
    "refuses to bind to %s",
    (host) => {
      expect(() => loadConfig({ HILO_RUNNER_HOST: host })).toThrow(/Refusing to bind/);
      expect(() => {
        assertLoopbackHost(host);
      }).toThrow(/127\.0\.0\.1/);
    },
  );

  it.each(["https://evil.example", "http://192.168.1.2:5173", "http://127.0.0.1:5173/path", "*"])(
    "refuses editor origin %s",
    (origin) => {
      expect(() => loadConfig({ HILO_EDITOR_ORIGINS: origin })).toThrow(/loopback only/);
    },
  );

  it("rejects invalid numbers with a readable message", () => {
    expect(() => loadConfig({ HILO_RUNNER_PORT: "70000" })).toThrow(/HILO_RUNNER_PORT/);
    expect(() => loadConfig({ HILO_AUTO_LOCK_MINUTES: "0" })).toThrow(/HILO_AUTO_LOCK_MINUTES/);
  });

  it("reads the mainnet gate strictly", () => {
    expect(loadConfig({ HILO_ENABLE_MAINNET: "1" }).mainnetEnabled).toBe(false);
    expect(loadConfig({ HILO_ENABLE_MAINNET: "true" }).mainnetEnabled).toBe(true);
  });
});

describe("access control", () => {
  let runner: TestRunner;
  beforeEach(async () => {
    runner = await startTestRunner();
  });
  afterEach(async () => {
    await runner.close();
  });

  const request = (headers: Record<string, string>, url = "/api/v1/session") =>
    runner.app.inject({ method: "GET", url, headers });

  it("answers health without a token, and nothing else", async () => {
    const health = await request({ host: "127.0.0.1:4317" }, "/api/v1/health");
    expect(health.json()).toEqual({ status: "ok", version: RUNNER_VERSION, mainnetEnabled: false });
    for (const url of [
      "/api/v1/session",
      "/api/v1/keystore",
      "/api/v1/wallets",
      "/api/v1/scripts",
    ]) {
      expect((await request({ host: "127.0.0.1:4317" }, url)).statusCode).toBe(401);
    }
  });

  it("accepts the session, and rejects wrong, malformed or forged ones", async () => {
    const auth = (value: string) => request({ host: "127.0.0.1:4317", authorization: value });
    const [id] = runner.session.split(".");
    expect((await auth(`Bearer ${runner.session}`)).statusCode).toBe(200);
    expect((await auth(`Bearer ${"0".repeat(64)}`)).statusCode).toBe(401);
    expect((await auth(`Bearer ${id ?? ""}.${"0".repeat(64)}`)).statusCode).toBe(401);
    expect((await auth(runner.session)).statusCode).toBe(401);
    expect((await auth(`Bearer ${runner.session.toUpperCase()}`)).statusCode).toBe(401);
  });

  describe("one-time startup link and sessions (ADR-0018)", () => {
    const post = (url: string, payload: unknown, authorization?: string) =>
      runner.app.inject({
        method: url === "/api/v1/session" ? "DELETE" : "POST",
        url,
        headers: {
          host: "127.0.0.1:4317",
          ...(authorization === undefined ? {} : { authorization: `Bearer ${authorization}` }),
        },
        ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
      });

    it("exchanges the printed code once, then prints a new one", async () => {
      const { sessions } = runner.ctx.auth;
      const code = sessions.startCode();
      const printed: string[] = [];
      sessions.onNewCode((next) => printed.push(next));
      const first = await post("/api/v1/session/claim", { code });
      const { session } = first.json<{ session: string }>();
      expect(session).toMatch(/^[0-9a-f]{32}\.[0-9a-f]{64}$/);
      expect(first.body).not.toContain(code);
      expect(printed).toEqual([sessions.startCode()]);
      expect(sessions.startCode()).not.toBe(code);

      const again = await post("/api/v1/session/claim", { code });
      expect(again.statusCode).toBe(401);
      expect(again.json()).toEqual({
        error:
          "This link was already used, or is from an earlier start of the runner. Open the newest link the runner printed.",
      });
      for (const wrong of ["0".repeat(64), "short", code.toUpperCase()]) {
        expect((await post("/api/v1/session/claim", { code: wrong })).statusCode).toBe(401);
      }
      expect(
        (await request({ host: "127.0.0.1:4317", authorization: `Bearer ${session}` })).statusCode,
      ).toBe(200);
    });

    it("lets a session invite one more tab, once, for two minutes", async () => {
      const invited = await post("/api/v1/session/invite", undefined, runner.session);
      const { code } = invited.json<{ code: string }>();
      expect((await post("/api/v1/session/invite", undefined)).statusCode).toBe(401);
      expect((await post("/api/v1/session/claim", { code })).statusCode).toBe(200);
      expect((await post("/api/v1/session/claim", { code })).statusCode).toBe(401);
    });

    it("ends a session when its tab forgets the runner", async () => {
      const ended = await post("/api/v1/session", undefined, runner.session);
      expect(ended.statusCode).toBe(200);
      expect((await runner.call("GET", "/api/v1/session")).statusCode).toBe(401);
    });

    it("stores only hashes, survives a restart, and deletes the old token file", () => {
      const stored = readFileSync(join(runner.dir, SESSIONS_FILE), "utf8");
      const [, secret] = runner.session.split(".");
      expect(stored).not.toContain(secret ?? "missing");
      expect(stored).not.toContain(runner.session);
      writeFileSync(join(runner.dir, LEGACY_TOKEN_FILE), "ab".repeat(32));
      const restarted = new Sessions({ dir: runner.dir });
      expect(existsSync(join(runner.dir, LEGACY_TOKEN_FILE))).toBe(false);
      expect(restarted.verify(runner.session)).toBe(runner.session.split(".")[0]);
      // A new start means a new code: the old printed link is dead.
      expect(restarted.claim(runner.ctx.auth.sessions.startCode())).toBeUndefined();
    });
  });

  it.each(["evil.example", "evil.example:4317", "127.0.0.1:9999", "localhost.evil.example:4317"])(
    "blocks DNS rebinding: Host %s",
    async (host) => {
      const response = await request({ host, authorization: `Bearer ${runner.session}` });
      expect(response.statusCode).toBe(403);
      expect((await request({ host }, "/api/v1/health")).statusCode).toBe(403);
    },
  );

  it.each(["127.0.0.1:4317", "localhost:4317", "[::1]:4317", "LOCALHOST:4317"])(
    "accepts Host %s",
    async (host) => {
      expect((await request({ host, authorization: `Bearer ${runner.session}` })).statusCode).toBe(
        200,
      );
    },
  );

  it.each(["https://evil.example", "http://127.0.0.1:1234", "null"])(
    "blocks other websites: Origin %s, even with the token",
    async (origin) => {
      const response = await request({
        host: "127.0.0.1:4317",
        origin,
        authorization: `Bearer ${runner.session}`,
      });
      expect(response.statusCode).toBe(403);
    },
  );

  it("accepts the editor origins", async () => {
    for (const origin of [
      "http://127.0.0.1:5173",
      "http://localhost:5173",
      "http://127.0.0.1:4317",
    ]) {
      const response = await request({
        host: "127.0.0.1:4317",
        origin,
        authorization: `Bearer ${runner.session}`,
      });
      expect(response.statusCode).toBe(200);
    }
  });

  it.each(["application/x-www-form-urlencoded", "text/plain", "multipart/form-data"])(
    "refuses non-JSON bodies: %s",
    async (type) => {
      const response = await runner.app.inject({
        method: "POST",
        url: "/api/v1/keystore/create",
        headers: {
          host: "127.0.0.1:4317",
          authorization: `Bearer ${runner.session}`,
          "content-type": type,
        },
        payload: `password=${TEST_PASSWORD}`,
      });
      expect(response.statusCode).toBe(415);
      expect(response.body).not.toContain(TEST_PASSWORD);
    },
  );

  it("proves it holds the session without revealing it, to anyone who asks", async () => {
    const hello = (nonce: string, session: string) =>
      runner.app.inject({
        method: "POST",
        url: "/api/v1/hello",
        headers: { host: "127.0.0.1:4317" },
        payload: { nonce, session },
      });
    const nonce = "0f".repeat(32);
    const [id = "", secret = ""] = runner.session.split(".");
    const answer = await hello(nonce, id);
    const { proof } = answer.json<{ proof: string }>();
    const key = createHash("sha256").update(runner.session).digest();
    expect(proof).toBe(
      createHmac("sha256", key).update(`hilo-runner-proof:${nonce}`).digest("hex"),
    );
    expect(answer.body).not.toContain(secret);
    expect((await hello("short", id)).statusCode).toBe(400);
    const unknown = await hello(nonce, "0".repeat(32));
    expect(unknown.statusCode).toBe(401);
    expect(unknown.json()).toEqual({
      error: "This tab's runner session has ended. Open the newest link the runner printed.",
    });
    // A fixed vector; the editor's copy lives in apps/editor/src/runner/runner-proof.test.ts.
    const vector = createHash("sha256")
      .update(`${"ab".repeat(16)}.${"cd".repeat(32)}`)
      .digest();
    expect(createHmac("sha256", vector).update(`hilo-runner-proof:${nonce}`).digest("hex")).toBe(
      "1b82c0006842a54b84d88b10b05142ef8165520dfffcb0358c76916dcd570967",
    );
  });

  it("names only the field, never keys the client chose, in validation errors", async () => {
    const response = await runner.call("POST", "/api/v1/keystore/verify", {
      answers: { "abandon ability able": "x" },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ error: "Invalid request: check answers." });
  });

  it("answers unknown routes without detail", async () => {
    const response = await runner.call("GET", "/api/v1/nope");
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ error: "Not found." });
  });
});

describe("WebSocket", () => {
  let runner: TestRunner;
  let port: number;
  beforeEach(async () => {
    runner = await startTestRunner({ HILO_RUNNER_PORT: "0" });
    await listen(runner.app, runner.ctx.config);
    port = (runner.app.server.address() as AddressInfo).port;
  });
  afterEach(async () => {
    await runner.close();
  });

  const connect = (ticket: string | undefined, headers: Record<string, string> = {}) =>
    new Promise<{ socket: WebSocket; first: unknown }>((resolve, reject) => {
      const query = ticket === undefined ? "" : `?ticket=${ticket}`;
      const socket = new WebSocket(`ws://127.0.0.1:${String(port)}/api/v1/events${query}`, {
        headers,
      });
      socket.once("message", (data: Buffer) => {
        resolve({ socket, first: JSON.parse(data.toString()) });
      });
      socket.once("unexpected-response", (_request, response) => {
        reject(new Error(`HTTP ${String(response.statusCode)}`));
      });
      socket.once("error", reject);
    });

  const ticket = async (): Promise<string> => {
    const response = await runner.app.inject({
      method: "POST",
      url: "/api/v1/ws-ticket",
      headers: { host: `127.0.0.1:${String(port)}`, authorization: `Bearer ${runner.session}` },
    });
    return response.json<{ ticket: string }>().ticket;
  };

  it("needs a fresh, single-use ticket", async () => {
    await expect(connect(undefined)).rejects.toThrow("HTTP 401");
    await expect(connect("f".repeat(48))).rejects.toThrow("HTTP 401");
    const valid = await ticket();
    const { socket, first } = await connect(valid);
    expect(first).toMatchObject({ type: "keystore", status: { state: "none" } });
    socket.close();
    await expect(connect(valid)).rejects.toThrow("HTTP 401");
  });

  it("refuses other websites even with a ticket", async () => {
    await expect(connect(await ticket(), { origin: "https://evil.example" })).rejects.toThrow(
      "HTTP 403",
    );
  });

  it("pushes keystore changes, such as an auto-lock", async () => {
    const { socket } = await connect(await ticket());
    const messages: unknown[] = [];
    socket.on("message", (data: Buffer) => messages.push(JSON.parse(data.toString())));
    await runner.setUpVault();
    runner.ctx.keystore.lock("inactivity");
    await expect.poll(() => messages.at(-1)).toMatchObject({ status: { state: "locked" } });
    socket.close();
  });

  it("listens on the loopback interface only", () => {
    expect((runner.app.server.address() as AddressInfo).address).toBe("127.0.0.1");
  });
});
