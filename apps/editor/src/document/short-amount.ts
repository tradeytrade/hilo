/**
 * "2.450284" for "2.4502843117565624": at most six decimals, trailing zeros dropped. For display
 * only; never for an amount that is sent.
 */
export function shortAmount(text: string): string {
  const [whole = "0", fraction = ""] = text.split(".");
  const kept = fraction.slice(0, 6).replace(/0+$/, "");
  return kept === "" ? whole : `${whole}.${kept}`;
}
