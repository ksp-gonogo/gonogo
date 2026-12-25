import { value } from "@ksp-gonogo/sitrep-sdk";
import { createPredictionClient, type WorkerLike } from "./client";
import type { CoastAsk } from "./flightPaths";
import {
  createPredictionPool,
  MOST_PREDICTION_WORKERS,
  predictionPoolSize,
  sharesInTurn,
} from "./pool";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerSource } from "./testing/keplerPaths";
import type { Prediction, PredictionInput } from "./types";
import {
  createRequestHandler,
  type WorkerRequest,
  type WorkerResponse,
} from "./worker";

const BATCHES = 2;

/* The seconds a pool test flies: these prove how runs are shared and handed on, not where they end up. */
const SECONDS = 10;

/* A flight that coasts in vacuum, so every run asks the provider for paths. */
const input = (): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(77_560),
  plan: {
    steps: [
      {
        id: "up",
        kind: "launch",
        inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
      },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
      },
    ],
  },
});

/**
 * A worker in this thread, each message crossing a structured clone on a later
 * tick as a real worker's does, after `lag` milliseconds. An answer for which
 * `heldUntil` gives a promise is delivered once that promise resolves.
 */
function fakeWorker(
  lag = 0,
  heldUntil?: (answer: WorkerResponse) => Promise<void> | undefined,
): WorkerLike & {
  asked: number[][];
  begun: (number | undefined)[];
  bodies: number;
  written: number;
} {
  const listeners: Array<(event: { data: WorkerResponse }) => void> = [];
  const handle = createRequestHandler(
    (data) => {
      const deliver = () =>
        setTimeout(() => {
          for (const l of listeners) l({ data: structuredClone(data) });
        }, lag);
      const held = heldUntil?.(data);
      if (held) void held.then(deliver);
      else deliver();
    },
    { batches: BATCHES },
  );
  const asked: number[][] = [];
  const worker = {
    asked,
    /* How many runs each job was told to begin before its first asks are sent. */
    begun: [] as (number | undefined)[],
    /* How many messages carried the craft, the plan and the system. */
    bodies: 0,
    /* How many characters of JSON every message together would be. */
    written: 0,
    postMessage: (message: WorkerRequest) => {
      if ("runs" in message) {
        asked.push([...(message.runs ?? [])]);
        worker.begun.push(message.askAfter);
      }
      if ("input" in message) worker.bodies += 1;
      worker.written += JSON.stringify(message).length;
      const copy = structuredClone(message);
      setTimeout(() => handle(copy), lag);
    },
    addEventListener: (_type, listener) => {
      listeners.push(listener);
    },
    terminate() {},
  } satisfies WorkerLike & {
    asked: number[][];
    begun: (number | undefined)[];
    bodies: number;
    written: number;
  };
  return worker;
}

/** Every partial prediction handed on, and the finished one. */
async function predicted(
  workers: WorkerLike[],
  pooled = true,
  maxTime?: number,
) {
  const client = pooled
    ? createPredictionPool(workers, { batches: BATCHES })
    : createPredictionClient(workers[0]);
  const partials: Prediction[] = [];
  const done = await client.predict({
    input: input(),
    paths: keplerSource,
    maxTime,
    onPartial: (p) => partials.push(p),
  });
  client.dispose();
  return { partials, done };
}

describe("a prediction shared among workers", () => {
  it("sends a worker the provider's places of the bodies once while predictions fly among the same answer", async () => {
    const worker = fakeWorker();
    const client = createPredictionPool([worker], { batches: BATCHES });
    const first = input();
    const places = JSON.stringify(first.system?.ephemeris?.bodies).length;
    expect(places).toBeGreaterThan(1_000_000);
    const before = await client.predict({
      input: first,
      paths: keplerSource,
      maxTime: SECONDS,
    });
    const sentFirst = worker.written;
    /* Another plan among the same answer of the provider, as an edit to a step makes. */
    const again = await client.predict({
      input: { ...first, plan: { steps: [...first.plan.steps] } },
      paths: keplerSource,
      maxTime: SECONDS,
    });
    client.dispose();
    expect(again).toEqual(before);
    expect(worker.written - sentFirst).toBeLessThan(places / 10);
  });

  it("sends each worker the craft, the plan and the system once, however many batches it flies", async () => {
    const alone = fakeWorker();
    const { done } = await predicted([alone], true, SECONDS);
    expect(done?.runs.length).toBe(done?.planned);
    expect(alone.asked.length).toBe(1 + BATCHES);
    expect(alone.bodies).toBe(1);

    const workers = [fakeWorker(), fakeWorker(), fakeWorker()];
    await predicted(workers, true, SECONDS);
    expect(workers.map((w) => w.bodies).every((n) => n <= 1)).toBe(true);
  });

  it("is the prediction one worker flies, run for run, with every partial in the same order, whichever worker flew which batch", async () => {
    const alone = await predicted([fakeWorker()], false, SECONDS);
    const one = await predicted([fakeWorker()], true, SECONDS);
    /* Workers that answer at different speeds finish their batches out of order. */
    const four = await predicted(
      [fakeWorker(0), fakeWorker(7), fakeWorker(1), fakeWorker(3)],
      true,
      SECONDS,
    );
    expect(alone.done?.runs).toHaveLength(1 + BATCHES * 8);
    expect(one.done).toEqual(alone.done);
    expect(four.done).toEqual(alone.done);
    expect(four.partials.map((p) => p.runs.length)).toEqual([
      1,
      ...Array.from({ length: BATCHES }, (_, i) => 1 + (i + 1) * 8),
    ]);
    expect(four.partials).toEqual(alone.partials);
    expect(one.partials).toEqual(alone.partials);
    /* The answer is the last partial handed on, the same object. */
    expect(four.done).toBe(four.partials.at(-1));
  });

  it("flies the main run first in the first worker, then shares the batches among them all", async () => {
    const workers = [fakeWorker(), fakeWorker(), fakeWorker(5)];
    await predicted(workers, true, SECONDS);
    expect(workers[0].asked[0]).toEqual([0]);
    const batches = workers.flatMap((w) => w.asked).filter((r) => r[0] !== 0);
    expect(batches.map((r) => r[0]).sort((a, b) => a - b)).toEqual([1, 9]);
    expect(workers.filter((w) => w.asked.length > 0).length).toBeGreaterThan(1);
  });

  it("flies only the runs it is asked for, the main run first when it is one of them, and hands back those runs in order", async () => {
    const workers = [fakeWorker(), fakeWorker(), fakeWorker(5)];
    const whole = await predicted([fakeWorker()], false, SECONDS);
    const pool = createPredictionPool(workers, { batches: BATCHES });
    const some = await pool.predict({
      input: input(),
      paths: keplerSource,
      maxTime: SECONDS,
      runs: [10, 0, 3, 3, 12],
    });
    pool.dispose();
    expect(some?.runs.map((r) => r.run)).toEqual([0, 3, 10, 12]);
    expect(workers[0].asked[0]).toEqual([0]);
    const rest = workers.flatMap((w) => w.asked).filter((r) => r[0] !== 0);
    expect(rest).toEqual([[3, 10, 12]]);
    for (const r of some?.runs ?? [])
      expect(r).toEqual(whole.done?.runs.find((x) => x.run === r.run));
  });

  it("starts a prediction of drawn runs alone with the first of them", async () => {
    const workers = [fakeWorker(), fakeWorker()];
    const pool = createPredictionPool(workers, { batches: BATCHES });
    const some = await pool.predict({
      input: input(),
      paths: keplerSource,
      maxTime: SECONDS,
      runs: [5, 6],
    });
    pool.dispose();
    expect(some?.runs.map((r) => r.run)).toEqual([5, 6]);
    expect(workers.flatMap((w) => w.asked)).toEqual([[5, 6]]);
  });

  it("answers an older prediction with nothing once a newer one is made, and a cancelled one with nothing", async () => {
    const pool = createPredictionPool([fakeWorker(), fakeWorker()], {
      batches: BATCHES,
    });
    const older = pool.predict({
      input: input(),
      paths: keplerSource,
      maxTime: SECONDS,
    });
    const newer = pool.predict({
      input: input(),
      paths: keplerSource,
      maxTime: SECONDS,
    });
    expect(await older).toBeUndefined();
    expect((await newer)?.runs).toHaveLength(1 + BATCHES * 8);
    const cancelled = pool.predict({
      input: input(),
      paths: keplerSource,
      maxTime: SECONDS,
    });
    pool.cancel();
    expect(await cancelled).toBeUndefined();
    pool.dispose();
  });

  it("flies a run again in full, answering the same object when asked again", async () => {
    const pool = createPredictionPool([fakeWorker(), fakeWorker()], {
      batches: BATCHES,
    });
    const prediction = await pool.predict({
      input: input(),
      paths: keplerSource,
      maxTime: SECONDS,
    });
    const full = await pool.full(10);
    expect(full?.run).toBe(10);
    expect(full?.outcome).toEqual(prediction?.runs[10].outcome);
    expect(await pool.full(10)).toBe(full);
    pool.dispose();
  });
});

describe("a prediction handed on as it forms", () => {
  /* Each run flies only its first seconds, long enough to report itself part way. */
  async function formed(workers: WorkerLike[]) {
    const client = createPredictionPool(workers, { batches: BATCHES });
    const partials: Prediction[] = [];
    const tracks: [number, number, number][] = [];
    const done = await client.predict({
      input: input(),
      paths: keplerSource,
      maxTime: SECONDS,
      asRunsEnd: true,
      onPartial: (p) => partials.push(p),
      onTrack: (run, track) =>
        tracks.push([run, track.length, track.at(-1)?.t ?? 0]),
    });
    client.dispose();
    return { partials, done, tracks };
  }

  /** Resolves once `worker` has given `count` answers of `type`. */
  function answered(
    worker: WorkerLike,
    type: WorkerResponse["type"],
    count: number,
  ) {
    return new Promise<void>((resolve) => {
      let given = 0;
      worker.addEventListener("message", ({ data }) => {
        if (data.type === type && ++given === count) resolve();
      });
    });
  }

  /**
   * The main run is handed on alone, then with every drawn run that ended
   * before it in one step, and each run after that is a step of its own.
   */
  function expectHandedOnAsRunsEnd(partials: readonly Prediction[]) {
    const [alone, ...grown] = partials.map((p) => p.runs.length);
    expect(alone).toBe(1);
    expect(grown[0]).toBeGreaterThan(1);
    expect(grown).toEqual(
      Array.from({ length: 18 - grown[0] }, (_, i) => grown[0] + i),
    );
    for (const partial of partials) {
      const numbers = partial.runs.map((r) => r.run ?? 0);
      expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    }
  }

  it("hands each run on as it ends, in number order, and finishes with the very prediction it would have given", async () => {
    const plain = await predicted([fakeWorker()], false, SECONDS);
    const { partials, done } = await formed([
      fakeWorker(4),
      fakeWorker(),
      fakeWorker(),
    ]);
    expect(done).toEqual(plain.done);
    expectHandedOnAsRunsEnd(partials);
    expect(partials.at(-1)).toBe(done);
  });

  it("hands on the drawn runs that ended before the main run in one step, after the main run alone", async () => {
    const plain = await predicted([fakeWorker()], false, SECONDS);
    const other = fakeWorker();
    const otherAsked = answered(other, "paths-ask", 1);
    const twoEnded = answered(other, "partial", 2);
    /* The main run asks once the drawn runs have, so its request carries what they ask, and ends once two of them have. */
    const main = fakeWorker(0, ({ type }) => {
      if (type === "paths-ask") return otherAsked;
      if (type === "result") return twoEnded;
    });
    const { partials, done } = await formed([main, other]);
    expect(partials[0].runs.map((r) => r.run)).toEqual([0]);
    expect(partials[1].runs.length).toBeGreaterThanOrEqual(3);
    expectHandedOnAsRunsEnd(partials);
    expect(partials.at(-1)).toBe(done);
    expect(done).toEqual(plain.done);
  });

  it("gives each worker its whole share of the drawn runs in one job, and flies them the same", async () => {
    const plain = await predicted([fakeWorker()], false, SECONDS);
    const one = fakeWorker();
    const alone = await formed([one]);
    expect(one.asked).toEqual([
      [0],
      Array.from({ length: BATCHES * 8 }, (_, i) => i + 1),
    ]);
    expect(alone.done).toEqual(plain.done);
    const two = [fakeWorker(), fakeWorker()];
    const shared = await formed(two);
    /* The second worker begins the first share while the first one flies the main run. */
    expect(two.map((w) => w.asked)).toEqual([
      [[0], [9, 10, 11, 12, 13, 14, 15, 16]],
      [[1, 2, 3, 4, 5, 6, 7, 8]],
    ]);
    expect(shared.done).toEqual(plain.done);
  });

  it("begins the other workers' shares while the main run flies, and gives the same prediction", async () => {
    const plain = await formed([fakeWorker()]);
    const two = [fakeWorker(), fakeWorker()];
    const client = createPredictionPool(two, { batches: BATCHES });
    /* The jobs the second worker had been sent when the main run was handed on. */
    let begun: number[][] | undefined;
    const done = await client.predict({
      input: input(),
      paths: keplerSource,
      maxTime: SECONDS,
      asRunsEnd: true,
      onPartial: () => {
        begun ??= two[1].asked.map((runs) => [...runs]);
      },
    });
    client.dispose();
    expect(begun).toEqual([[1, 2, 3, 4, 5, 6, 7, 8]]);
    expect(done).toEqual(plain.done);
  });

  it("flies no drawn run where the main run never leaves the pad", async () => {
    const two = [fakeWorker(), fakeWorker()];
    const client = createPredictionPool(two, { batches: BATCHES });
    const grounded = { ...input(), plan: { steps: [] } };
    const partials: number[] = [];
    const done = await client.predict({
      input: grounded,
      paths: keplerSource,
      maxTime: SECONDS,
      asRunsEnd: true,
      onPartial: (p) => partials.push(p.runs.length),
    });
    client.dispose();
    expect(done?.runs.map((r) => r.run ?? 0)).toEqual([0]);
    expect(done?.planned).toBe(1);
    expect(partials).toEqual([1]);
  });

  it("tells a worker to begin two runs of its share before their first asks are sent", async () => {
    const worker = fakeWorker();
    const client = createPredictionPool([worker], { batches: BATCHES });
    await client.predict({
      input: input(),
      paths: keplerSource,
      maxTime: SECONDS,
      asRunsEnd: true,
    });
    client.dispose();
    expect(worker.begun).toEqual([undefined, 2]);
  });

  it("hands on the track of a run still in the air", async () => {
    const { tracks, done } = await formed([fakeWorker(), fakeWorker()]);
    const main = tracks.filter(([run]) => run === 0);
    expect(main.length).toBeGreaterThan(0);
    expect(main[0][2]).toBeLessThan(done?.runs[0].track.at(-1)?.t ?? 0);
  });

  it("hands on a track of no more points than the screen draws", async () => {
    /* Each reading of the clock is a send's spacing later, so every report of a run sends its track. */
    let now = 0;
    const clock = vi
      .spyOn(performance, "now")
      .mockImplementation(() => (now += 500));
    /* Two runs, flown past the seconds at which either would have more points than its limit. */
    const client = createPredictionClient(fakeWorker());
    const longest = [
      { points: 0, t: 0 },
      { points: 0, t: 0 },
    ];
    await client.predict({
      input: input(),
      paths: keplerSource,
      runs: [0, 1],
      maxTime: 200,
      onTrack: (run, track) => {
        const of = longest[run];
        of.points = Math.max(of.points, track.length);
        of.t = Math.max(of.t, track.at(-1)?.t ?? 0);
      },
    });
    client.dispose();
    clock.mockRestore();
    const [main, drawn] = longest;
    expect(main.t).toBeGreaterThan(160);
    expect(drawn.t).toBeGreaterThan(160);
    expect(main.points).toBeLessThanOrEqual(150);
    expect(drawn.points).toBeLessThanOrEqual(48);
  });

  it("hands on no run early unless it is asked to", async () => {
    const client = createPredictionPool([fakeWorker()], { batches: BATCHES });
    const grown: number[] = [];
    await client.predict({
      input: input(),
      paths: keplerSource,
      maxTime: SECONDS,
      onPartial: (p) => grown.push(p.runs.length),
      onFlown: () => {},
    });
    client.dispose();
    expect(grown).toEqual([1, 9, 17]);
  });
});

describe("how many prediction workers a page runs", () => {
  it("is one fewer than the machine's processors, at most four and at least one", () => {
    expect(predictionPoolSize(16)).toBe(MOST_PREDICTION_WORKERS);
    expect(predictionPoolSize(4)).toBe(3);
    expect(predictionPoolSize(2)).toBe(1);
    expect(predictionPoolSize(1)).toBe(1);
    expect(predictionPoolSize(undefined)).toBe(1);
    expect(predictionPoolSize(Number.NaN)).toBe(1);
  });
});

describe("sharesInTurn", () => {
  const refused = (ut: number) => ({
    kind: "refused" as const,
    refusal: String(ut),
    stillWorking: false,
  });

  it("sends what the other shares wait to ask with the first share's request", async () => {
    const sent: number[][] = [];
    const turns = sharesInTurn({
      paths: async (asks) => {
        sent.push(asks.map((ask) => ask.ut));
        return asks.map((ask) => refused(ask.ut));
      },
    });
    const ask = (ut: number): CoastAsk => ({
      bodyIndex: 1,
      mu: 1,
      ut,
      toUt: ut + 1,
      pos: [1, 0, 0],
      vel: [0, 1, 0],
      maxPoints: 2,
    });
    const [first, second, third] = [1, 2, 3].map((n) => turns.of(n));
    const settle = () => new Promise((tick) => setTimeout(tick, 0));
    const c = third.paths([ask(3)]);
    const b = second.paths([ask(21), ask(22)]);
    await settle();
    expect(sent).toEqual([]);
    const a = await first.paths([ask(1)]);
    expect(sent).toEqual([[1, 3, 21, 22]]);
    expect(a).toEqual([refused(1)]);
    expect(await b).toEqual([refused(21), refused(22)]);
    expect(await c).toEqual([refused(3)]);
    /* Once the first share has ended, the next one's waiting ask is sent with the last one's. */
    const later = third.paths([ask(32)]);
    const next = second.paths([ask(23)]);
    await settle();
    expect(sent).toHaveLength(1);
    turns.ended(1);
    expect(await next).toEqual([refused(23)]);
    expect(await later).toEqual([refused(32)]);
    expect(sent[1]).toEqual([23, 32]);
  });
});
