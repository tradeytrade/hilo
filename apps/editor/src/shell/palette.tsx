import { NODE_CATEGORIES, nodeRegistry } from "@hilo/nodes";
import { useReactFlow } from "@xyflow/react";
import { clsx } from "clsx";
import { Search } from "lucide-react";
import { useId, useState, type ReactElement } from "react";
import { addBlock, viewCenter } from "../canvas/actions";
import { BLOCK_MIME } from "../canvas/canvas";
import type { FlowNode, WireEdge } from "../canvas/flow-store";
import { CATEGORY_MARKER, CATEGORY_STRIPE } from "../canvas/styles";

export function Palette(): ReactElement {
  const flow = useReactFlow<FlowNode, WireEdge>();
  const [query, setQuery] = useState("");
  const searchId = useId();
  const needle = query.trim().toLowerCase();
  const groups = NODE_CATEGORIES.map((category) => ({
    category,
    blocks: nodeRegistry
      .all()
      .filter(
        (block) =>
          block.category === category.id &&
          [block.title, block.description, category.label].some((text) =>
            text.toLowerCase().includes(needle),
          ),
      ),
  })).filter(({ blocks }) => blocks.length > 0);

  return (
    <nav aria-label="Block palette" className="min-h-0 overflow-y-auto border-r border-line p-2.5">
      <label htmlFor={searchId} className="sr-only">
        Search blocks
      </label>
      <div className="mb-2.5 flex items-center gap-2 rounded-md bg-panel-2 px-2 py-1.5 focus-within:outline-2 focus-within:outline-brand">
        <Search className="size-3.5 text-muted" aria-hidden="true" />
        <input
          id={searchId}
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          placeholder="Search blocks…"
          className="w-full bg-transparent text-ink placeholder:text-muted focus:outline-none"
        />
      </div>
      {groups.map(({ category, blocks }) => (
        <section key={category.id} aria-label={category.label}>
          <h2 className="mt-2 mb-1 flex items-center gap-1.5 text-[11px] font-normal text-muted">
            <span
              className={clsx("size-2 rounded-[2px]", CATEGORY_MARKER[category.id])}
              aria-hidden="true"
            />
            {category.label}
          </h2>
          <ul>
            {blocks.map((block) => (
              <li key={block.type}>
                <button
                  type="button"
                  draggable
                  title={block.description}
                  className={clsx(
                    "my-0.5 w-full cursor-grab rounded-[5px] border-l-3 bg-panel-2 px-2.5 py-0.5 text-left hover:bg-node",
                    CATEGORY_STRIPE[category.id],
                  )}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(BLOCK_MIME, block.type);
                    event.dataTransfer.effectAllowed = "copy";
                  }}
                  onClick={(event) => {
                    // Keyboard activation (Enter or Space) has no pointer position.
                    if (event.detail === 0) {
                      addBlock(block.type, viewCenter(flow));
                    }
                  }}
                  onDoubleClick={() => {
                    addBlock(block.type, viewCenter(flow));
                  }}
                >
                  {block.title}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {groups.length === 0 && (
        <p className="px-1 py-2 text-xs text-muted">No block matches “{query}”.</p>
      )}
    </nav>
  );
}
