import { itemTypeOf, type PinType } from "@hilo/graph";
import type { NodeCategoryId } from "@hilo/nodes";

/** Static class names, so Tailwind can see them. */
export const CATEGORY_FILL: Record<NodeCategoryId, string> = {
  triggers: "bg-cat-triggers-fill",
  flow: "bg-cat-flow-fill",
  wallets: "bg-cat-wallets-fill",
  actions: "bg-cat-actions-fill",
  tokens: "bg-cat-tokens-fill",
  safety: "bg-cat-safety-fill",
  lists: "bg-cat-lists-fill",
  data: "bg-cat-data-fill",
  output: "bg-cat-output-fill",
};

export const CATEGORY_MARKER: Record<NodeCategoryId, string> = {
  triggers: "bg-cat-triggers",
  flow: "bg-cat-flow",
  wallets: "bg-cat-wallets",
  actions: "bg-cat-actions",
  tokens: "bg-cat-tokens",
  safety: "bg-cat-safety",
  lists: "bg-cat-lists",
  data: "bg-cat-data",
  output: "bg-cat-output",
};

export const CATEGORY_STRIPE: Record<NodeCategoryId, string> = {
  triggers: "border-cat-triggers",
  flow: "border-cat-flow",
  wallets: "border-cat-wallets",
  actions: "border-cat-actions",
  tokens: "border-cat-tokens",
  safety: "border-cat-safety",
  lists: "border-cat-lists",
  data: "border-cat-data",
  output: "border-cat-output",
};

export const CATEGORY_COLOR: Record<NodeCategoryId, string> = {
  triggers: "var(--color-cat-triggers)",
  flow: "var(--color-cat-flow)",
  wallets: "var(--color-cat-wallets)",
  actions: "var(--color-cat-actions)",
  tokens: "var(--color-cat-tokens)",
  safety: "var(--color-cat-safety)",
  lists: "var(--color-cat-lists)",
  data: "var(--color-cat-data)",
  output: "var(--color-cat-output)",
};

export function isCategory(id: string): id is NodeCategoryId {
  return id in CATEGORY_FILL;
}

export function pinColor(type: PinType): string {
  // A list has the color of what it holds; its handle has another shape.
  return `var(--color-pin-${(itemTypeOf(type) ?? type).toLowerCase()})`;
}
