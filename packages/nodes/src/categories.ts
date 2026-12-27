/**
 * Palette categories in display order. Colors live in the design tokens (`@hilo/ui`), keyed by
 * category id, so this package stays free of presentation concerns.
 */
export const NODE_CATEGORIES = [
  { id: "triggers", label: "Triggers", description: "Decide when a script starts." },
  { id: "flow", label: "Flow control", description: "Order, branch, loop and wait." },
  { id: "wallets", label: "Wallets", description: "Create, select and inspect wallets." },
  { id: "actions", label: "Actions", description: "Transfers and swaps that move funds." },
  { id: "tokens", label: "Tokens", description: "Create your own tokens and manage them." },
  { id: "safety", label: "Safety", description: "Checks and confirmations before acting." },
  { id: "lists", label: "Lists", description: "Several wallets, tokens or values at once." },
  { id: "data", label: "Data", description: "Values: amounts, tokens, networks, math." },
  { id: "output", label: "Output", description: "Logs, notifications and variables." },
] as const;

export type NodeCategoryId = (typeof NODE_CATEGORIES)[number]["id"];

export function categoryLabel(id: NodeCategoryId): string {
  const category = NODE_CATEGORIES.find((c) => c.id === id);
  if (category === undefined) {
    throw new Error(`Unknown node category "${id}".`);
  }
  return category.label;
}
