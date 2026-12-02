import { value } from "@ksp-gonogo/sitrep-sdk";
import { createPredictionClient, type WorkerLike } from "./client";
import {
  createPredictionPool,
  MOST_PREDICTION_WORKERS,
  predictionPoolSize,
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

/** A worker in this thread, each message crossing a structured clone on a later tick as a real worker's does, after `lag` milliseconds. */
function fakeWorker(lag = 0): WorkerLike & { asked: number[][] } {
  const listeners: Array<(event: { data: WorkerResponse }) => void> = [];
  const handle = createRequestHandler(
    (data) =>
      setTimeout(() => {
        for (const l of listeners) l({ data: structuredClone(data) });
      }, lag),
    { batches: BATCHES },
  );
  const asked: number[][] = [];
  return {
    asked,
    postMessage: (message: WorkerRequest) => {
      if (message.type === "predict") asked.push([...(message.runs ?? [])]);
      const copy = structuredClone(message);
      setTimeout(() => handle(copy), lag);
    },
    addEventListener: (_type, listener) => {
      listeners.push(listener);
    },
    terminate() {},
  };
}

/** Every partial prediction handed on, and the finished one. */
async function predicted(workers: WorkerLike[], pooled = true) {
  const client = pooled
    ? createPredictionPool(workers)
    : createPredictionClient(workers[0]);
  const partials: Prediction[] = [];
  const done = await client.predict({
    input: input(),
    paths: keplerSource,
    onPartial: (p) => partials.push(p),
  });
  client.dispose();
  return { partials, done };
}

describe("a prediction shared among workers", () => {
  it("is the prediction one worker flies, run for run, with every partial in the same order, whichever worker flew which batch", async () => {
    const alone = await predicted([fakeWorker()], false);
    const one = await predicted([fakeWorker()]);
    /* Workers that answer at different speeds finish their batches out of order. */
    const four = await predicted([
      fakeWorker(0),
      fakeWorker(7),
      fakeWorker(1),
      fakeWorker(3),
    ]);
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
  }, 180_000);

  it("flies the main run first in the first worker, then shares the batches among them all", async () => {
    const workers = [fakeWorker(), fakeWorker(), fakeWorker(5)];
    await predicted(workers);
    expect(workers[0].asked[0]).toEqual([0]);
    const batches = workers.flatMap((w) => w.asked).filter((r) => r[0] !== 0);
    expect(batches.map((r) => r[0]).sort((a, b) => a - b)).toEqual([1, 9]);
    expect(workers.filter((w) => w.asked.length > 0).length).toBeGreaterThan(1);
  });

  it("answers an older prediction with nothing once a newer one is made, and a cancelled one with nothing", async () => {
    const pool = createPredictionPool([fakeWorker(), fakeWorker()]);
    const older = pool.predict({ input: input(), paths: keplerSource });
    const newer = pool.predict({ input: input(), paths: keplerSource });
    expect(await older).toBeUndefined();
    expect((await newer)?.runs).toHaveLength(1 + BATCHES * 8);
    const cancelled = pool.predict({ input: input(), paths: keplerSource });
    pool.cancel();
    expect(await cancelled).toBeUndefined();
    pool.dispose();
  });

  it("flies a run again in full, answering the same object when asked again", async () => {
    const pool = createPredictionPool([fakeWorker(), fakeWorker()]);
    const prediction = await pool.predict({
      input: input(),
      paths: keplerSource,
    });
    const full = await pool.full(10);
    expect(full?.run).toBe(10);
    expect(full?.outcome).toEqual(prediction?.runs[10].outcome);
    expect(await pool.full(10)).toBe(full);
    pool.dispose();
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
