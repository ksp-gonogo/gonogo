/** A little over a second, so two clocks a few milliseconds apart agree on what one second held. */
const WINDOW_MS = 1_100;

/**
 * Lets at most `most` asks start in any one second, in the order they asked,
 * except that an ask made with `first` set starts before every ask waiting
 * without it. Await the returned function before each ask.
 */
export function askPacer(most: number): (first?: boolean) => Promise<void> {
  const started: number[] = [];
  const front: (() => void)[] = [];
  const back: (() => void)[] = [];
  let draining = false;
  const drain = async () => {
    if (draining) return;
    draining = true;
    while (front.length + back.length > 0) {
      while (started.length >= most) {
        const wait = started[0] + WINDOW_MS - Date.now();
        if (wait <= 0) started.shift();
        else await new Promise((resolve) => setTimeout(resolve, wait));
      }
      started.push(Date.now());
      (front.shift() ?? back.shift())?.();
    }
    draining = false;
  };
  return (first = false) =>
    new Promise<void>((resolve) => {
      (first ? front : back).push(resolve);
      void drain();
    });
}
