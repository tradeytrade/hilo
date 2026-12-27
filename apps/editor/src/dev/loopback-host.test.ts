import { describe, expect, it } from "vitest";
import { isLoopbackHost } from "./loopback-host";

describe("isLoopbackHost", () => {
  it.each(["127.0.0.1:5173", "localhost:5173", "LOCALHOST", "[::1]:5173", "127.0.0.1"])(
    "accepts %s",
    (host) => {
      expect(isLoopbackHost(host)).toBe(true);
    },
  );

  it.each([
    undefined,
    "",
    "evil.example:5173",
    "localhost.evil.example",
    "127.0.0.1.nip.io:5173",
    "127.0.0.2:5173",
    "[::2]:5173",
    "localhost:5173:1",
    "user@localhost",
  ])("refuses %s", (host) => {
    expect(isLoopbackHost(host)).toBe(false);
  });
});
