/** The most asks one merged request carries, so a reply stays a size the socket moves in one go. */
export const MOST_ASKS_PER_REQUEST = 128;

/**
 * Sends the asks that are waiting for a turn to reach the game as one request,
 * and gives each caller the answers to its own asks, in the order it asked.
 * Useful for the prediction's runs, which fly in several workers and each ask
 * for paths of their own at the same moment, so the game is spoken to once for
 * all of them. Used by the planning feeder for the paths a flight coasts along.
 *
 * `wait` resolves when a request may be sent, and asks made before it does
 * join the one that goes then. `send` answers each ask it is given, in order,
 * or `undefined` when the game gave no answer, and takes no turn of its own.
 * At most {@link MOST_ASKS_PER_REQUEST} asks go in one request, and the rest go
 * in the next.
 */
export function mergedAsks<Ask, Answer>(
  wait: () => Promise<void>,
  send: (
    asks: readonly Ask[],
  ) => Promise<readonly (Answer | undefined)[] | undefined>,
): (
  asks: readonly Ask[],
) => Promise<readonly (Answer | undefined)[] | undefined> {
  interface Waiting {
    asks: readonly Ask[];
    resolve: (answers: readonly (Answer | undefined)[] | undefined) => void;
    reject: (reason: unknown) => void;
  }
  let waiting: Waiting[] = [];
  let scheduled = false;

  const flush = async () => {
    scheduled = false;
    const taken: Waiting[] = [];
    let count = 0;
    /* A caller's asks travel together, so one that does not fit waits for the next request, unless it is the first and too big alone. */
    while (waiting.length > 0) {
      const next = waiting[0];
      if (taken.length > 0 && count + next.asks.length > MOST_ASKS_PER_REQUEST)
        break;
      taken.push(next);
      count += next.asks.length;
      waiting.shift();
    }
    if (waiting.length > 0) schedule();
    try {
      const answers = await send(taken.flatMap((w) => w.asks));
      let from = 0;
      for (const w of taken) {
        w.resolve(answers?.slice(from, from + w.asks.length));
        from += w.asks.length;
      }
    } catch (error) {
      for (const w of taken) w.reject(error);
    }
  };

  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    wait().then(flush, (error: unknown) => {
      scheduled = false;
      const failed = waiting;
      waiting = [];
      for (const w of failed) w.reject(error);
    });
  };

  return (asks) =>
    new Promise((resolve, reject) => {
      waiting.push({ asks, resolve, reject });
      schedule();
    });
}
