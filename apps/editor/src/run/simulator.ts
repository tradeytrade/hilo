import type { FromSimulator, StartRequest, ToSimulator } from "./protocol";

export interface Simulator {
  start: (request: StartRequest, receive: (message: FromSimulator) => void) => void;
  stop: () => void;
}

/** Runs simulations in a Web Worker, so a long one never freezes the canvas. */
export function createWorkerSimulator(): Simulator {
  let worker: Worker | undefined;
  const post = (message: ToSimulator): void => {
    worker?.postMessage(message);
  };
  return {
    start: (request, receive) => {
      worker ??= new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
      worker.onmessage = ({ data }: MessageEvent<FromSimulator>) => {
        receive(data);
      };
      post({ type: "start", ...request });
    },
    stop: () => {
      post({ type: "stop" });
    },
  };
}
