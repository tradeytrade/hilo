const LOOPBACK_NAMES = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * True if a Host header names this machine by a loopback name. The dev server's proxy rewrites
 * Host for the runner, so it must refuse other names itself (DNS rebinding). Vite checks plain
 * requests, but not the WebSocket upgrades it proxies.
 */
export function isLoopbackHost(host: string | undefined): boolean {
  if (host === undefined) {
    return false;
  }
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d{1,5}))?$/.exec(host.trim().toLowerCase());
  return match?.[1] !== undefined && LOOPBACK_NAMES.has(match[1]);
}
