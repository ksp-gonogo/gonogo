/** A little over a second, so two clocks a few milliseconds apart agree on what one second held. */
const WINDOW_MS = 1_100;

/**
 * Lets at most `most` bytes start in any one second, in the order asked. Await
 * the returned function with a send's size before the send. A send larger
 * than `most` starts alone, and holds back what follows it for as many
 * seconds as it is times `most`, so the bytes over any longer while keep to
 * the same rate.
 */
export function bytePacer(most: number): (bytes: number) => Promise<void> {
  const started: { until: number; bytes: number }[] = [];
  const waiting: { bytes: number; start: () => void }[] = [];
  let draining = false;
  const held = () => started.reduce((sum, s) => sum + s.bytes, 0);
  const drain = async () => {
    if (draining) return;
    draining = true;
    for (let next = waiting[0]; next; next = waiting[0]) {
      while (started.length > 0 && held() + next.bytes > most) {
        const wait = started[0].until - Date.now();
        if (wait <= 0) started.shift();
        else await new Promise((resolve) => setTimeout(resolve, wait));
      }
      started.push({
        until: Date.now() + WINDOW_MS * Math.max(1, next.bytes / most),
        bytes: Math.min(next.bytes, most),
      });
      waiting.shift();
      next.start();
    }
    draining = false;
  };
  return (bytes) =>
    new Promise<void>((start) => {
      waiting.push({ bytes, start });
      void drain();
    });
}
