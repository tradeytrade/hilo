import type { NodeProps } from "@xyflow/react";
import { clsx } from "clsx";
import { memo, type ReactElement } from "react";
import { pinsOf } from "../document/node-types";
import type { RerouteNode } from "./flow-store";
import { PinHandle } from "./pin-handle";

function Reroute({ data: { node }, selected }: NodeProps<RerouteNode>): ReactElement | null {
  const { inputs, outputs } = pinsOf(node);
  const input = inputs.in;
  const output = outputs.out;
  if (input === undefined || output === undefined) {
    return null;
  }
  return (
    <div
      data-node-type="core.reroute"
      className={clsx(
        "hilo-reroute relative size-4 rounded-full bg-line-strong",
        selected && "outline-2 outline-offset-1 outline-ink",
      )}
    >
      <PinHandle pinId="in" pin={input} label="In" side="input" wired target="none" />
      <PinHandle pinId="out" pin={output} label="Out" side="output" wired target="none" />
    </div>
  );
}

export const RerouteNodeView = memo(
  Reroute,
  (a, b) => a.data === b.data && a.selected === b.selected,
);
