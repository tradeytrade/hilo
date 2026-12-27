/** "At 20:32:17, 5 minutes after the quote": this machine's time, as the editor shows it. */
export function expiresText(at: number, seconds: number): string {
  const time = new Date(at).toLocaleTimeString("en-GB", { hour12: false });
  const after =
    seconds % 60 === 0
      ? `${String(seconds / 60)} minute${seconds === 60 ? "" : "s"}`
      : `${String(seconds)} seconds`;
  return `At ${time}, ${after} after the quote`;
}
