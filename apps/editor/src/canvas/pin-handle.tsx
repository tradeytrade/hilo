import { isExecPin, isListPinType, type Pin } from "@hilo/graph";
import { Handle, Position } from "@xyflow/react";
import { clsx } from "clsx";
import type { ReactElement } from "react";
import { pinColor } from "./styles";

export interface PinHandleProps {
  readonly pinId: string;
  readonly pin: Pin;
  readonly label: string;
  readonly side: "input" | "output";
  readonly wired: boolean;
  /** While a wire is being dragged: whether it may end here. */
  readonly target: "none" | "match" | "dimmed";
}

export function PinHandle({
  pinId,
  pin,
  label,
  side,
  wired,
  target,
}: PinHandleProps): ReactElement {
  const color = pinColor(pin.type);
  return (
    <Handle
      id={pinId}
      type={side === "input" ? "target" : "source"}
      position={side === "input" ? Position.Left : Position.Right}
      aria-label={`${label} (${pin.type} ${side})`}
      data-pin-type={pin.type}
      data-target={target}
      className={clsx(
        "hilo-pin",
        isExecPin(pin) && "hilo-pin-exec",
        isListPinType(pin.type) && "hilo-pin-list",
        target === "dimmed" && "opacity-20",
      )}
      style={{
        backgroundColor:
          wired || isExecPin(pin) || isListPinType(pin.type) ? color : "var(--color-node)",
        borderColor: color,
      }}
    />
  );
}
