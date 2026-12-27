import { afterEach, describe, expect, it } from "vitest";
import { claimSession, codeFromText, forgetSession, readSession } from "./session";

const CODE = "ab".repeat(32);
const SESSION = `${"cd".repeat(16)}.${"ef".repeat(32)}`;

describe("runner sessions in the editor", () => {
  afterEach(() => {
    forgetSession();
  });

  it("reads the code from the printed link or the bare code, and nothing else", () => {
    expect(codeFromText(`http://127.0.0.1:5173/#code=${CODE}`)).toBe(CODE);
    expect(codeFromText(`  ${CODE}\n`)).toBe(CODE);
    expect(codeFromText(`http://127.0.0.1:5173/#token=${CODE}`)).toBeUndefined();
    expect(codeFromText(`#code=${CODE}ff`)).toBeUndefined();
    expect(codeFromText("hello")).toBeUndefined();
  });

  it("keeps the session for this tab only, after the runner accepts the code", async () => {
    const sent: string[] = [];
    await claimSession(CODE, (_input, init) => {
      sent.push(init?.body as string);
      return Promise.resolve(Response.json({ session: SESSION }));
    });
    expect(sent).toEqual([JSON.stringify({ code: CODE })]);
    expect(readSession()).toBe(SESSION);
    expect(sessionStorage.getItem("hilo:runner-session")).toBe(SESSION);
    expect(localStorage.length).toBe(0);
  });

  it("passes on the runner's own refusal, and keeps nothing", async () => {
    const refusal = "This link was already used.";
    await expect(
      claimSession(CODE, () => Promise.resolve(Response.json({ error: refusal }, { status: 401 }))),
    ).rejects.toThrow(refusal);
    await expect(
      claimSession(CODE, () => Promise.resolve(Response.json({ session: "not a session" }))),
    ).rejects.toThrow(/did not accept/);
    expect(readSession()).toBeUndefined();
  });
});
