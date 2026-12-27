import { useReactFlow } from "@xyflow/react";
import { useEffect } from "react";
import {
  addComment,
  deleteSelection,
  duplicateSelection,
  frameSelection,
  pasteText,
  selectAll,
  selectionText,
  viewCenter,
} from "./canvas/actions";
import type { FlowNode, WireEdge } from "./canvas/flow-store";
import { redo, undo, type Point } from "./document/doc-store";
import { saveNow } from "./persistence/script-session";
import { showNotice, useUi } from "./ui-store";

export interface Shortcut {
  readonly keys: string;
  readonly action: string;
}

export const SHORTCUTS: readonly Shortcut[] = [
  { keys: "Space / double-click", action: "Add block" },
  { keys: "Drop a wire on empty canvas", action: "Add a compatible block" },
  { keys: "Ctrl + Z", action: "Undo" },
  { keys: "Ctrl + Shift + Z / Ctrl + Y", action: "Redo" },
  { keys: "Ctrl + C / X / V", action: "Copy, cut, paste (also between scripts)" },
  { keys: "Ctrl + D", action: "Duplicate" },
  { keys: "Delete / Backspace", action: "Delete selection" },
  { keys: "Ctrl + A", action: "Select all" },
  { keys: "F", action: "Frame selection (or everything)" },
  { keys: "C", action: "Add comment (around the selection)" },
  { keys: "Double-click a wire", action: "Add reroute point" },
  { keys: "Drag on empty canvas", action: "Box select" },
  { keys: "Shift + click", action: "Add to selection" },
  { keys: "Right or middle drag", action: "Pan" },
  { keys: "Mouse wheel", action: "Zoom" },
  { keys: "Ctrl + S", action: "Save" },
  { keys: "?", action: "This list" },
];

/** True when keys belong to a field, menu or dialog instead of the canvas. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("input, textarea, select, [contenteditable], [role=dialog], [role=menu]") !==
      null
  );
}

/** Space and Enter activate a focused control; they must not also act on the canvas. */
function isControl(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest("button, a, [role=tab], [role=radio]") !== null
  );
}

export function useHotkeys(): void {
  const flow = useReactFlow<FlowNode, WireEdge>();
  useEffect(() => {
    let pointer: Point | undefined;
    const overCanvas = (): Point | undefined => {
      const element = pointer && document.elementFromPoint(pointer.x, pointer.y);
      return element?.closest(".react-flow") ? pointer : undefined;
    };
    const spot = (): { screen: Point; at: Point } => {
      const screen = overCanvas();
      if (screen !== undefined) {
        return { screen, at: flow.screenToFlowPosition(screen) };
      }
      const at = viewCenter(flow);
      return { screen: flow.flowToScreenPosition(at), at };
    };

    const onPointerMove = (event: PointerEvent): void => {
      pointer = { x: event.clientX, y: event.clientY };
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && key === "s") {
        event.preventDefault();
        void saveNow();
        return;
      }
      if (isTyping(event.target)) {
        return;
      }
      const run = (action: () => void): void => {
        event.preventDefault();
        action();
      };
      if (mod) {
        if (key === "z") {
          run(event.shiftKey ? redo : undo);
        } else if (key === "y") {
          run(redo);
        } else if (key === "d") {
          run(duplicateSelection);
        } else if (key === "a") {
          run(selectAll);
        }
        return;
      }
      if (event.altKey) {
        return;
      }
      if (key === "delete" || key === "backspace") {
        run(deleteSelection);
      } else if (event.key === "?") {
        run(() => {
          useUi.setState({ cheatsheet: true });
        });
      } else if (key === " " && !isControl(event.target)) {
        run(() => {
          useUi.setState({ quickAdd: spot() });
        });
      } else if (key === "f") {
        run(() => {
          frameSelection(flow);
        });
      } else if (key === "c") {
        run(() => {
          addComment(spot().at);
        });
      }
    };

    const onCopy = (event: ClipboardEvent): void => {
      const selected = window.getSelection()?.toString() ?? "";
      const text = isTyping(event.target) || selected !== "" ? undefined : selectionText();
      if (text !== undefined) {
        event.preventDefault();
        event.clipboardData?.setData("text/plain", text);
        if (event.type === "cut") {
          deleteSelection();
        }
      }
    };
    const onPaste = (event: ClipboardEvent): void => {
      if (isTyping(event.target)) {
        return;
      }
      const text = event.clipboardData?.getData("text/plain") ?? "";
      const at = overCanvas();
      const place =
        at === undefined
          ? { offset: 40 }
          : { at: flow.screenToFlowPosition(at, { snapToGrid: true }) };
      if (pasteText(text, place)) {
        event.preventDefault();
      } else if (text !== "") {
        showNotice("The clipboard does not hold Hilo blocks.");
      }
    };

    window.addEventListener("pointermove", onPointerMove, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCopy);
    document.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCopy);
      document.removeEventListener("paste", onPaste);
    };
  }, [flow]);
}
