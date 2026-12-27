export type IdPrefix = "scr" | "n" | "e" | "c" | "run";

export function newId(prefix: IdPrefix): string {
  return `${prefix}_${crypto.randomUUID()}`;
}
