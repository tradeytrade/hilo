import { useConnection } from "@xyflow/react";
import type { PinRef } from "../document/connections";

export interface ConnectingPin extends PinRef {
  readonly side: "source" | "target";
}

/** The pin a wire is being dragged from. The selector returns text, so it re-renders only on change. */
export function useConnectingPin(): ConnectingPin | undefined {
  const key = useConnection((connection) =>
    connection.inProgress
      ? JSON.stringify([
          connection.fromNode.id,
          connection.fromHandle.id ?? "",
          connection.fromHandle.type,
        ])
      : "",
  );
  if (key === "") {
    return undefined;
  }
  const [node, pin, side] = JSON.parse(key) as [string, string, "source" | "target"];
  return { node, pin, side };
}
