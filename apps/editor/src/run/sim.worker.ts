import type { ToSimulator } from "./protocol";
import { simulate } from "./simulate";

let current: AbortController | undefined;

addEventListener("message", ({ data }: MessageEvent<ToSimulator>) => {
  if (data.type === "stop") {
    current?.abort();
    return;
  }
  const controller = new AbortController();
  current = controller;
  void simulate(data, controller.signal, (message) => {
    postMessage(message);
  });
});
