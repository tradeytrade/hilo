import { NodeResizer, type NodeProps } from "@xyflow/react";
import { clsx } from "clsx";
import { GripVertical } from "lucide-react";
import { memo, type ReactElement } from "react";
import { useDocStore } from "../document/doc-store";
import type { CommentNode } from "./flow-store";
import { TextField } from "./values/text-field";

function Comment({ id, data: { comment }, selected }: NodeProps<CommentNode>): ReactElement {
  const updateComment = useDocStore((state) => state.updateComment);
  return (
    <>
      <NodeResizer
        isVisible={selected}
        minWidth={120}
        minHeight={80}
        onResizeEnd={(_event, { x, y, width, height }) => {
          updateComment(id, { rect: { x, y, w: width, h: height } });
        }}
      />
      <div
        data-node-type="comment"
        className={clsx(
          "h-full w-full rounded-lg border bg-ink/5",
          selected ? "border-ink" : "border-line-strong",
        )}
      >
        <div className="hilo-comment-header pointer-events-auto flex cursor-grab items-center gap-1 rounded-t-lg bg-ink/10 p-1.5 font-medium">
          <GripVertical className="size-4 shrink-0 text-muted" aria-label="Drag comment" />
          <TextField
            label="Comment text"
            value={comment.text}
            onCommit={(text) => {
              updateComment(id, { text });
              return undefined;
            }}
          />
        </div>
      </div>
    </>
  );
}

export const CommentNodeView = memo(
  Comment,
  (a, b) => a.data === b.data && a.selected === b.selected,
);
