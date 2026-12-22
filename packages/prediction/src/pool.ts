import {
  createPredictionClient,
  type FramedRequest,
  type PredictionClient,
  type PredictionRequest,
  type WorkerLike,
} from "./client";
import type { CoastSource } from "./flightPaths";
import { feasibilityOf, RUNS_PER_BATCH } from "./predict";
import type { FramedRun, Prediction, PredictionRun } from "./types";

/** The most prediction workers a page runs at once. */
export const MOST_PREDICTION_WORKERS = 4;

/* How many runs of its share a worker starts before their first asks are sent. */
const FIRST_RUNS = 2;

/**
 * `source` as each of several shares asks it, where a share is known by its
 * number. The share of the lowest number still flying sets the pace: what it
 * asks is sent at once, in one request with whatever the other shares are
 * waiting to ask, and a share that is not the lowest waits for that request.
 */
export function sharesInTurn(source: CoastSource) {
  type Asks = Parameters<CoastSource["paths"]>[0];
  type Answers = Awaited<ReturnType<CoastSource["paths"]>>;
  const flying = new Set<number>();
  const waiting: {
    share: number;
    asks: Asks;
    answer: (answers: Answers | Promise<Answers>) => void;
  }[] = [];
  const first = () => Math.min(...flying);
  /* Sends `asks` with every ask waiting, and gives each waiting ask its part of the answer. */
  const send = (asks: Asks): Promise<Answers> => {
    const riding = waiting.splice(0);
    const sent = source.paths([...asks, ...riding.flatMap((r) => r.asks)]);
    let from = asks.length;
    for (const ride of riding) {
      const at = from;
      from += ride.asks.length;
      ride.answer(
        sent.then((answers) => answers?.slice(at, at + ride.asks.length)),
      );
    }
    return sent.then((answers) => answers?.slice(0, asks.length));
  };
  return {
    of(share: number): CoastSource {
      flying.add(share);
      return {
        paths: (asks) =>
          share <= first()
            ? send(asks)
            : new Promise<Answers>((answer) => {
                waiting.push({ share, asks, answer });
              }),
      };
    },
    ended(share: number) {
      flying.delete(share);
      /* What the next share to set the pace was waiting to ask is sent now, with the others'. */
      const next = waiting.findIndex((ask) => ask.share <= first());
      if (next < 0) return;
      const [ask] = waiting.splice(next, 1);
      ask.answer(send(ask.asks));
    },
  };
}

/**
 * How many prediction workers to run on a machine with `processors` logical
 * processors: one fewer than it has, so the page keeps one for itself, and at
 * most {@link MOST_PREDICTION_WORKERS}. Always at least 1, and 1 when the
 * count is not known.
 */
export function predictionPoolSize(processors: number | undefined): number {
  if (processors === undefined || !Number.isFinite(processors)) return 1;
  return Math.max(1, Math.min(processors - 1, MOST_PREDICTION_WORKERS));
}

type AnyRun = PredictionRun | FramedRun;

/**
 * Runs predictions across several web workers, as one {@link PredictionClient}.
 * The main run flies first, in the first worker, and is handed on alone; the
 * batches of drawn runs are then shared among every worker, each taking the
 * next batch when it is free. The page is handed the batches in their own
 * order whichever worker flew them, so every partial prediction and the
 * finished one are the ones a single worker gives for the same request.
 * A prediction handed on as each run ends is shared out once instead, each
 * worker flying its whole share of the drawn runs together.
 *
 * A worker keeps the provider modules it has loaded from one prediction to
 * the next. A run asked for in full, and the craft's balance, are answered by
 * the first worker. With one worker this flies the runs in the order a lone
 * {@link createPredictionClient} does.
 */
export function createPredictionPool(
  workers: readonly WorkerLike[],
): PredictionClient {
  if (workers.length === 0) throw new Error("a prediction pool needs a worker");
  const clients = workers.map(createPredictionClient);
  const first = clients[0];

  /* The newest prediction, kept after it ends so its runs can still be asked for in full. */
  let round:
    | {
        cancelled: boolean;
        fulls: Map<number, Promise<AnyRun | undefined>>;
      }
    | undefined;

  const cancel = () => {
    if (!round) return;
    round.cancelled = true;
    round = undefined;
    for (const client of clients) client.cancel();
  };

  const predict = async (
    request: PredictionRequest | FramedRequest,
  ): Promise<Prediction<AnyRun> | undefined> => {
    cancel();
    const mine = { cancelled: false, fulls: new Map() };
    round = mine;
    const {
      onPartial,
      onProgress,
      onFlown,
      onTrack,
      runs: wanted,
      ...rest
    } = request;
    /* Asked for some runs only, the pool flies those and hands back those. */
    const some =
      wanted === undefined
        ? undefined
        : [...new Set(wanted)]
            .filter((n) => Number.isInteger(n) && n >= 0)
            .sort((a, b) => a - b);
    const handOn = onPartial as
      | ((prediction: Prediction<AnyRun>) => void)
      | undefined;
    let done = 0;
    const progress = (_done: number, of: number) => {
      if (!mine.cancelled) onProgress?.(++done, of);
    };
    /* Each worker's request differs only in the runs it flies, so a worker is sent the rest once. */
    const shared = { ...rest, sharedAs: mine } as FramedRequest;
    const fly = (
      client: PredictionClient,
      runs: readonly number[],
      ended?: (runs: readonly AnyRun[]) => void,
      atOnce?: number,
      askAfter?: number,
      paths?: CoastSource,
    ) =>
      client.predict({
        ...shared,
        runs,
        ...(paths ? { paths } : {}),
        ...(atOnce === undefined ? {} : { atOnce }),
        ...(askAfter === undefined ? {} : { askAfter }),
        ...(onTrack
          ? {
              onTrack: (run, track) => {
                if (!mine.cancelled) onTrack(run, track);
              },
            }
          : {}),
        ...(ended
          ? { onPartial: (p: Prediction<AnyRun>) => ended(p.runs) }
          : {}),
        onProgress: progress,
        onFlown: (run: number, seconds: number, ended: boolean) => {
          if (!mine.cancelled) onFlown?.(run, seconds, ended);
        },
      } as FramedRequest) as Promise<Prediction<AnyRun> | undefined>;

    try {
      /* The main run flies alone first, as the one that places the rest; a prediction of drawn runs only starts with the first of them. */
      const headRuns =
        some === undefined || some[0] === 0
          ? [0]
          : some.slice(0, RUNS_PER_BATCH);
      const flying = fly(first, headRuns);
      /*
       * The other workers are sent the request while the main run flies, one
       * in each turn of the page: sent together once it has flown, their
       * copies are made in one turn, which holds the screen for all of them.
       */
      const drawnRunsFollow =
        rest.batches !== 0 &&
        (some === undefined || some.length > headRuns.length);
      if (drawnRunsFollow)
        void (async () => {
          for (const client of clients.slice(1)) {
            await new Promise((turn) => setTimeout(turn, 0));
            if (mine.cancelled || round !== mine) return;
            client.hold(shared);
          }
        })();
      const main = await flying;
      if (!main || mine.cancelled) return undefined;
      let latest = main;
      handOn?.(latest);
      const drawn =
        some === undefined
          ? Array.from(
              { length: Math.max(0, main.planned - 1) },
              (_, i) => i + 1,
            )
          : some.slice(headRuns.length);
      /*
       * A worker flies the runs of one job together. Handed on as each run
       * ends, the runs are shared out once, a worker's whole share in one job.
       * It begins a few of them, and another each time it would otherwise wait
       * on the provider, and sends what its runs ask as one request once the
       * last is answered. So the first runs end early where runs mostly
       * compute, and the provider is sent few requests where they mostly
       * wait. Handed on a batch at a time, a job is one batch.
       */
      const askAfter = request.asRunsEnd ? FIRST_RUNS : undefined;
      const jobSize = request.asRunsEnd
        ? RUNS_PER_BATCH *
          Math.max(1, Math.ceil(drawn.length / RUNS_PER_BATCH / clients.length))
        : RUNS_PER_BATCH;
      /* The runs after the first job, in groups that fly in one worker. */
      const jobs = Array.from(
        { length: Math.ceil(drawn.length / jobSize) },
        (_, i) => drawn.slice(i * jobSize, (i + 1) * jobSize),
      );
      const batches = jobs.length;
      const flown: (readonly AnyRun[] | undefined)[] = [];
      let merged: AnyRun[] = [...main.runs];
      const handOnMerged = () => {
        latest = {
          ...main,
          runs: [...merged],
          feasibility: feasibilityOf(request.input, merged),
        };
        handOn?.(latest);
      };
      /* With `asRunsEnd`, each run is handed on as it ends, put in the order of its number. */
      const ended = request.asRunsEnd
        ? (runs: readonly AnyRun[]) => {
            if (mine.cancelled) return;
            const fresh = runs.filter((r) => !merged.includes(r));
            if (fresh.length === 0) return;
            merged = [...merged, ...fresh].sort(
              (a, b) => (a.run ?? 0) - (b.run ?? 0),
            );
            handOnMerged();
          }
        : undefined;
      /* The provider answers one request at a time, so the shares ask it in the same requests, at the pace of one share flown alone. */
      const turns =
        request.asRunsEnd && rest.paths ? sharesInTurn(rest.paths) : undefined;
      let next = 1;
      let handed = 1;
      /* Hands the page each batch that follows the last one handed on, so the runs keep the order of a lone worker. */
      const handOnInOrder = () => {
        for (let runs = flown[handed]; runs; runs = flown[handed]) {
          merged.push(...runs);
          flown[handed] = undefined;
          handed += 1;
          handOnMerged();
        }
      };
      await Promise.all(
        clients.map(async (client) => {
          while (!mine.cancelled && next <= batches) {
            const batch = next++;
            const numbers = jobs[batch - 1];
            const got = await fly(
              client,
              numbers,
              ended,
              jobSize,
              askAfter,
              turns?.of(batch),
            ).finally(() => turns?.ended(batch));
            if (!got || mine.cancelled) return;
            if (ended) continue;
            flown[batch] = got.runs;
            handOnInOrder();
          }
        }),
      );
      return mine.cancelled ? undefined : latest;
    } catch (e) {
      if (mine.cancelled) return undefined;
      cancel();
      throw e;
    }
  };

  return {
    predict: predict as PredictionClient["predict"],
    full(run) {
      const asked = round;
      if (!asked) return Promise.resolve(undefined);
      const had = asked.fulls.get(run);
      if (had) return had;
      const flown = first.full(run);
      asked.fulls.set(run, flown);
      /* A run that could not be flown is not kept, so it can be asked for again. */
      void flown.then((r) => {
        if (!r) asked.fulls.delete(run);
      });
      return flown;
    },
    balance: (request) => first.balance(request),
    cancel,
    dispose() {
      round = undefined;
      for (const client of clients) client.dispose();
    },
  };
}
