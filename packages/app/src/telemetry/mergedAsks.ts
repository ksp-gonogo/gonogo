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
 * in the next. At most `most` requests are out at once: the next waits for a
 * turn and for one out to be answered, or given up on by `send` calling the
 * `release` it is passed, so a game that answers slowly is not sent more than
 * it can work through.
 *
 * A caller that aborts its `withdrawn` before its asks have gone is answered
 * `undefined` and they are not sent. `send` is given a signal that aborts once
 * every caller in its request has withdrawn.
 */
export function mergedAsks<Ask, Answer>(
  wait: () => Promise<void>,
  send: (
    asks: readonly Ask[],
    release: () => void,
    withdrawn: AbortSignal,
  ) => Promise<readonly (Answer | undefined)[] | undefined>,
  most = Number.POSITIVE_INFINITY,
): (
  asks: readonly Ask[],
  withdrawn?: AbortSignal,
) => Promise<readonly (Answer | undefined)[] | undefined> {
  interface Waiting {
    asks: readonly Ask[];
    withdrawn?: AbortSignal;
    resolve: (answers: readonly (Answer | undefined)[] | undefined) => void;
    reject: (reason: unknown) => void;
  }
  let waiting: Waiting[] = [];
  let scheduled = false;
  let out = 0;

  /* A slot is given back once, when the request is answered or given up on, whichever comes first. */
  const holdSlot = () => {
    out += 1;
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      out -= 1;
      if (waiting.length > 0) schedule();
    };
  };

  const flush = async () => {
    scheduled = false;
    if (waiting.length === 0) return;
    const free = holdSlot();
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
    const request = new AbortController();
    const withdrawIfAll = () => {
      if (taken.every((w) => w.withdrawn?.aborted)) request.abort();
    };
    for (const w of taken)
      w.withdrawn?.addEventListener("abort", withdrawIfAll, { once: true });
    try {
      const answers = await send(
        taken.flatMap((w) => w.asks),
        free,
        request.signal,
      );
      let from = 0;
      for (const w of taken) {
        w.resolve(answers?.slice(from, from + w.asks.length));
        from += w.asks.length;
      }
    } catch (error) {
      for (const w of taken) w.reject(error);
    } finally {
      free();
    }
  };

  const schedule = () => {
    if (scheduled || out >= most) return;
    scheduled = true;
    wait().then(flush, (error: unknown) => {
      scheduled = false;
      const failed = waiting;
      waiting = [];
      for (const w of failed) w.reject(error);
    });
  };

  return (asks, withdrawn) =>
    new Promise((resolve, reject) => {
      if (withdrawn?.aborted) {
        resolve(undefined);
        return;
      }
      const entry = { asks, withdrawn, resolve, reject };
      withdrawn?.addEventListener(
        "abort",
        () => {
          const at = waiting.indexOf(entry);
          if (at < 0) return;
          waiting.splice(at, 1);
          resolve(undefined);
        },
        { once: true },
      );
      waiting.push(entry);
      schedule();
    });
}
