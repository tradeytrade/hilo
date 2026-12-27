/** What creates or restores the mainnet vault, typed. The runner checks the same words. */
export const MAINNET_PHRASE = "create mainnet vault";

export function phraseTyped(text: string): boolean {
  return text.trim().toLowerCase() === MAINNET_PHRASE;
}
