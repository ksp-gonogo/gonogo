/** How many of the newest messages are remembered. */
const KEPT = 256;

interface Noted {
  atMs: number;
  what: string;
}

const ring: (Noted | undefined)[] = new Array(KEPT);
let written = 0;

/**
 * Notes a message from the game as received at `atMs`, in milliseconds since
 * the page loaded, by its kind, its event name and its Topic, as in
 * "event timeline-reset vessel.orbit".
 */
export function noteMessage(
  message: { type: string; topic?: string; name?: string },
  atMs: number = performance.now(),
): void {
  const what = [message.type, message.name, message.topic]
    .filter((part) => typeof part === "string" && part !== "")
    .join(" ");
  ring[written % KEPT] = { atMs, what };
  written += 1;
}

/** What each remembered message received from `fromMs` to `toMs` was, oldest first. */
export function messagesBetween(fromMs: number, toMs: number): string[] {
  const found: string[] = [];
  for (let i = Math.max(0, written - KEPT); i < written; i++) {
    const noted = ring[i % KEPT];
    if (noted && noted.atMs >= fromMs && noted.atMs <= toMs)
      found.push(noted.what);
  }
  return found;
}
