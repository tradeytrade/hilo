/** Why something failed, in words, for a list of results. */
export function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
