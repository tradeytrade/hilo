import { describe, expect, it } from "vitest";
import { expectedProof, runnerProvesSession } from "./runner-proof";

const SESSION = `${"ab".repeat(16)}.${"cd".repeat(32)}`;
const NONCE = "0f".repeat(32);
/** HMAC-SHA256(SHA-256(SESSION), "hilo-runner-proof:" + NONCE); the runner's test checks it too. */
const VECTOR = "1b82c0006842a54b84d88b10b05142ef8165520dfffcb0358c76916dcd570967";

/** Answers like a runner that holds `session`. */
function runnerWith(session: string): typeof fetch {
  return async (_input, init) => {
    const { nonce } = JSON.parse(init?.body as string) as { nonce: string };
    return Response.json({ proof: await expectedProof(session, nonce) });
  };
}

describe("runner proof", () => {
  it("computes the same HMAC as the runner", async () => {
    expect(await expectedProof(SESSION, NONCE)).toBe(VECTOR);
  });

  it("trusts only a runner that knows the session, and sends only its public id", async () => {
    const sent: string[] = [];
    const spy: typeof fetch = (input, init) => {
      sent.push(JSON.stringify(init));
      return runnerWith(SESSION)(input, init);
    };
    expect(await runnerProvesSession(SESSION, spy)).toBe("proven");
    expect(sent.join()).toContain("ab".repeat(16));
    expect(sent.join()).not.toContain("cd".repeat(32));
    const other = `${"ab".repeat(16)}.${"ef".repeat(32)}`;
    expect(await runnerProvesSession(SESSION, runnerWith(other))).toBe("impostor");
  });

  it("tells an ended session apart, and trusts no answer it cannot read", async () => {
    const answer =
      (body: unknown, status = 200): typeof fetch =>
      () =>
        Promise.resolve(Response.json(body, { status }));
    expect(await runnerProvesSession(SESSION, answer({ error: "ended" }, 401))).toBe("ended");
    expect(await runnerProvesSession(SESSION, answer({ proof: "00" }))).toBe("impostor");
    expect(await runnerProvesSession(SESSION, answer({}))).toBe("impostor");
    expect(await runnerProvesSession(SESSION, answer({ error: "no" }, 404))).toBe("impostor");
    expect(await runnerProvesSession(SESSION, () => Promise.reject(new Error("down")))).toBe(
      "impostor",
    );
  });
});
