import {
  BaseEdge,
  getBezierPath,
  type ConnectionLineComponentProps,
  type EdgeProps,
} from "@xyflow/react";
import { memo, type ReactElement } from "react";
import { useDocStore } from "../document/doc-store";
import { pinsOf } from "../document/node-types";
import { useRunStore } from "../run/run-store";
import type { FlowNode, WireEdge } from "./flow-store";
import { pinColor } from "./styles";

function Wire({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  selected,
}: EdgeProps<WireEdge>): ReactElement {
  const [path, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  });
  const active = useRunStore((state) => state.activeEdges.has(id));
  const done = useRunStore((state) => state.doneEdges.has(id));
  const type = data?.pinType ?? "exec";
  const exec = type === "exec";
  const color = done && exec ? "var(--color-ok)" : pinColor(type);
  return (
    <g data-wire={id} data-wire-type={type} data-active={active} data-done={done}>
      <BaseEdge
        path={path}
        interactionWidth={16}
        style={{
          stroke: selected === true ? "var(--color-brand)" : color,
          strokeWidth: (exec ? 3 : 2.2) + (selected === true ? 1 : 0),
          strokeOpacity: exec ? 0.95 : 0.8,
        }}
      />
      {active && (
        <path d={path} className="hilo-flowing" style={{ stroke: "var(--color-on-fill)" }} />
      )}
      {data?.converts === true && (
        <circle
          cx={labelX}
          cy={labelY}
          r={4}
          fill="var(--color-canvas)"
          stroke={color}
          strokeWidth={2}
        >
          <title>Converted automatically</title>
        </circle>
      )}
    </g>
  );
}

export const WireEdgeView = memo(Wire);

/** The wire being dragged, in the color of the pin it comes from. Dashed over an invalid target. */
export function WirePreview({
  fromNode,
  fromHandle,
  fromX,
  fromY,
  toX,
  toY,
  fromPosition,
  toPosition,
  connectionStatus,
}: ConnectionLineComponentProps<FlowNode>): ReactElement {
  const node = useDocStore((state) => state.doc.nodes.find(({ id }) => id === fromNode.id));
  const pins = node && pinsOf(node);
  const pinId = fromHandle.id ?? "";
  const type = (fromHandle.type === "source" ? pins?.outputs[pinId] : pins?.inputs[pinId])?.type;
  const [path] = getBezierPath({
    sourceX: fromX,
    sourceY: fromY,
    targetX: toX,
    targetY: toY,
    sourcePosition: fromPosition,
    targetPosition: toPosition,
  });
  return (
    <path
      d={path}
      fill="none"
      stroke={connectionStatus === "invalid" ? "var(--color-danger)" : pinColor(type ?? "exec")}
      strokeWidth={3}
      strokeDasharray={connectionStatus === "invalid" ? "6 5" : undefined}
    />
  );
}
