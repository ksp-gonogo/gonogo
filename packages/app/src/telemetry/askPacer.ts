/** A little over a second, so two clocks a few milliseconds apart agree on what one second held. */
const WINDOW_MS = 1_100;

/**
 * Lets at most `most` asks start in any one second, in the order they asked.
 * Await the returned function before each ask.
 */
export function askPacer(most: number): () => Promise<void> {
  const started: number[] = [];
  let queue: Promise<void> = Promise.resolve();
  return () => {
    queue = queue.then(async () => {
      while (started.length >= most) {
        const wait = started[0] + WINDOW_MS - Date.now();
        if (wait <= 0) started.shift();
        else await new Promise((resolve) => setTimeout(resolve, wait));
      }
      started.push(Date.now());
    });
    return queue;
  };
}
