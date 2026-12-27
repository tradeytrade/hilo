import { spawn } from "node:child_process";

/**
 * Opens `url` in the default browser. The URL is passed as one argument, never through a shell
 * that would parse it, so its `#code=` fragment arrives intact.
 */
export function openBrowser(url: string): void {
  const [command, args] =
    process.platform === "win32"
      ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(command, args, { stdio: "ignore", detached: true, windowsHide: true });
  child.on("error", () => {
    process.stdout.write(`Could not open a browser. Open this link yourself: ${url}\n`);
  });
  child.unref();
}
