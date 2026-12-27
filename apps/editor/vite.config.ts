import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { isLoopbackHost } from "./src/dev/loopback-host";

const RUNNER_URL = `http://127.0.0.1:${process.env.HILO_RUNNER_PORT ?? "4317"}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // Loopback only, like the runner. Never expose the editor on the LAN.
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      // Token images and metadata files, for the previews.
      "/meta": {
        target: RUNNER_URL,
        changeOrigin: true,
        bypass: (request) => (isLoopbackHost(request.headers.host) ? undefined : false),
      },
      "/api": {
        target: RUNNER_URL,
        // The runner checks that Host names it (DNS rebinding protection), so the proxy rewrites
        // it, and therefore checks the original itself first: Vite skips its own host check for
        // the WebSocket upgrades it proxies. false answers 404.
        changeOrigin: true,
        ws: true,
        bypass: (request) => (isLoopbackHost(request.headers.host) ? undefined : false),
      },
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4173,
    strictPort: true,
  },
});
