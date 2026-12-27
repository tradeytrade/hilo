import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  SelectionMode,
  useReactFlow,
  type Connection,
  type OnConnectEnd,
  type OnReconnect,
} from "@xyflow/react";
import { nodeRegistry } from "@hilo/nodes";
import { useCallback, useEffect, type DragEvent, type MouseEvent, type ReactElement } from "react";
import { checkConnection } from "../document/connections";
import { useDocStore } from "../document/doc-store";
import { clearNotice, showNotice, useUi } from "../ui-store";
import { FIT, GRID, addBlock, snap } from "./actions";
import { BlockNodeView } from "./block-node";
import { CommentNodeView } from "./comment-node";
import { useFlowStore, type FlowNode, type WireEdge } from "./flow-store";
import { RerouteNodeView } from "./reroute-node";
import { CATEGORY_COLOR, isCategory } from "./styles";
import { WireEdgeView, WirePreview } from "./wire-edge";

/** Drag-and-drop type for blocks dragged from the palette. */
export const BLOCK_MIME = "application/x-hilo-block";

const NODE_TYPES = { block: BlockNodeView, reroute: RerouteNodeView, comment: CommentNodeView };
const EDGE_TYPES = { wire: WireEdgeView };
const SNAP: [number, number] = [GRID, GRID];
const PAN_BUTTONS = [1, 2];

interface Ends {
  source: string;
  target: string;
  sourceHandle?: string | null;
  targetHandle?: string | null;
}

function pinRefs(ends: Ends) {
  return {
    from: { node: ends.source, pin: ends.sourceHandle ?? "" },
    to: { node: ends.target, pin: ends.targetHandle ?? "" },
  };
}

function isValidConnection(ends: Connection | WireEdge): boolean {
  const { from, to } = pinRefs(ends);
  return checkConnection(useDocStore.getState().doc, from, to).ok;
}

function onConnect(connection: Connection): void {
  const { from, to } = pinRefs(connection);
  const problem = useDocStore.getState().connect(from, to);
  if (problem === undefined) {
    clearNotice();
  } else {
    showNotice(problem);
  }
}

const onReconnect: OnReconnect<WireEdge> = (edge, connection) => {
  const { from, to } = pinRefs(connection);
  const problem = useDocStore.getState().reconnect(edge.id, from, to);
  if (problem === undefined) {
    clearNotice();
  } else {
    showNotice(problem);
  }
};

function miniMapColor(node: FlowNode): string {
  if (node.type === "comment") {
    return "transparent";
  }
  const category = nodeRegistry.get(node.data.node.type)?.category ?? "";
  return isCategory(category) ? CATEGORY_COLOR[category] : "var(--color-cat-output)";
}

function clientPoint(event: globalThis.MouseEvent | TouchEvent): { x: number; y: number } {
  const touch = "changedTouches" in event ? event.changedTouches[0] : event;
  return { x: touch?.clientX ?? 0, y: touch?.clientY ?? 0 };
}

export function Canvas(): ReactElement {
  const flow = useReactFlow<FlowNode, WireEdge>();
  const nodes = useFlowStore((state) => state.nodes);
  const edges = useFlowStore((state) => state.edges);
  const onNodesChange = useFlowStore((state) => state.onNodesChange);
  const notice = useUi((state) => state.notice);
  const empty = nodes.length === 0;
  const scriptId = useDocStore((state) => state.doc.id);

  // Show the whole script when one is opened, but never move the view while editing.
  useEffect(() => {
    const timer = setTimeout(() => {
      if (useFlowStore.getState().nodes.length === 0) {
        void flow.setViewport({ x: 0, y: 0, zoom: 1 });
      } else {
        void flow.fitView(FIT);
      }
    }, 0);
    return () => {
      clearTimeout(timer);
    };
  }, [flow, scriptId]);

  const onConnectEnd = useCallback<OnConnectEnd>(
    (event, state) => {
      const { fromNode, fromHandle, toNode, toHandle } = state;
      if (fromNode === null) {
        return;
      }
      const pin = { node: fromNode.id, pin: fromHandle.id ?? "" };
      if (toHandle !== null) {
        // Dropped on a pin that refused it: say why.
        const there = { node: toHandle.nodeId, pin: toHandle.id ?? "" };
        if (toHandle.type !== fromHandle.type && state.isValid !== true) {
          const [from, to] = fromHandle.type === "source" ? [pin, there] : [there, pin];
          const check = checkConnection(useDocStore.getState().doc, from, to);
          if (!check.ok) {
            showNotice(check.reason);
          }
        }
        return;
      }
      if (toNode === null) {
        const screen = clientPoint(event);
        useUi.setState({
          quickAdd: {
            screen,
            at: flow.screenToFlowPosition(screen),
            from: { pin, side: fromHandle.type },
          },
        });
      }
    },
    [flow],
  );

  const onDrop = useCallback(
    (event: DragEvent) => {
      const type = event.dataTransfer.getData(BLOCK_MIME);
      if (nodeRegistry.get(type) !== undefined) {
        event.preventDefault();
        addBlock(type, flow.screenToFlowPosition({ x: event.clientX, y: event.clientY }));
      }
    },
    [flow],
  );

  const onDoubleClick = useCallback(
    (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.classList.contains("react-flow__pane")) {
        const screen = { x: event.clientX, y: event.clientY };
        useUi.setState({ quickAdd: { screen, at: flow.screenToFlowPosition(screen) } });
      }
    },
    [flow],
  );

  return (
    <main
      aria-label="Canvas"
      className="relative min-h-0 min-w-0 bg-canvas"
      onDoubleClick={onDoubleClick}
      onDrop={onDrop}
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes(BLOCK_MIME)) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }
      }}
    >
      <ReactFlow<FlowNode, WireEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodesChange={onNodesChange}
        onEdgesChange={(changes) => {
          for (const change of changes.getByType("select")) {
            useFlowStore.getState().selectEdge(change.id, change.selected);
          }
        }}
        onNodeDragStart={(_event, node) => {
          useFlowStore.getState().beginDrag(node);
        }}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        onReconnect={onReconnect}
        onEdgeDoubleClick={(event, edge) => {
          const at = flow.screenToFlowPosition({ x: event.clientX, y: event.clientY });
          useDocStore.getState().insertReroute(edge.id, snap({ x: at.x - 8, y: at.y - 8 }));
        }}
        isValidConnection={isValidConnection}
        connectionLineComponent={WirePreview}
        connectionRadius={24}
        elevateEdgesOnSelect={false}
        snapToGrid
        snapGrid={SNAP}
        selectionOnDrag
        selectionMode={SelectionMode.Partial}
        panOnDrag={PAN_BUTTONS}
        panActivationKeyCode={null}
        deleteKeyCode={null}
        zoomOnDoubleClick={false}
        minZoom={0.15}
        maxZoom={2}
        forceColorMode="dark"
        proOptions={{ hideAttribution: false }}
      >
        <Background
          id="fine"
          variant={BackgroundVariant.Lines}
          gap={GRID}
          color="var(--color-grid-fine)"
        />
        <Background
          id="coarse"
          variant={BackgroundVariant.Lines}
          gap={GRID * 5}
          bgColor="transparent"
          color="var(--color-grid-coarse)"
        />
        <MiniMap<FlowNode>
          pannable
          zoomable
          position="bottom-left"
          style={{ width: 132, height: 84 }}
          nodeColor={miniMapColor}
        />
        <Controls showInteractive={false} position="bottom-right" orientation="horizontal" />
      </ReactFlow>
      {empty && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="max-w-sm rounded-lg border border-line bg-panel/90 p-5 text-center shadow-node">
            <p className="text-sm font-semibold">This script is empty</p>
            <p className="mt-1 text-muted">
              Drag a block from the left, or press Space to search. White wires set the order,
              colored wires carry values.
            </p>
          </div>
        </div>
      )}
      {notice !== undefined && (
        <div
          role="alert"
          className="absolute top-3 left-1/2 z-30 max-w-lg -translate-x-1/2 rounded-md border border-danger bg-chrome px-3 py-1.5 text-ink shadow-node"
        >
          {notice}
        </div>
      )}
    </main>
  );
}
