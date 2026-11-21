import type { Prediction, PredictionInput, PredictionRun } from "./types";
import type {
  ProviderModule,
  WaitEndRef,
  WorkerRequest,
  WorkerResponse,
} from "./worker";

/** The part of a web worker the client uses. */
export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  addEventListener(
    type: "message",
    listener: (event: { data: WorkerResponse }) => void,
  ): void;
  terminate(): void;
}

export interface PredictionRequest {
  input: PredictionInput;
  aeroModels?: readonly ProviderModule[];
  pilot?: ProviderModule;
  /** What the pilot's registration built from the Topics it reads, handed to each run it begins. */
  pilotSettings?: unknown;
  /** The relay that answers what the runs of the pilot and of the wait-end rules send. */
  relay?: (message: unknown) => Promise<unknown>;
  /** The wait-end rules of the plan's steps. */
  waitEnds?: readonly WaitEndRef[];
  onProgress?: (done: number, of: number) => void;
  /** Called with the prediction so far: after its main run, then after each batch of drawn runs. */
  onPartial?: (prediction: Prediction) => void;
}

/** A prediction worker as a page holds it. Made by {@link createPredictionClient}. */
export interface PredictionClient {
  /**
   * Predicts in the worker. A newer call supersedes the one before it: the
   * older prediction is cancelled and its promise answers `undefined`.
   */
  predict(request: PredictionRequest): Promise<Prediction | undefined>;
  /**
   * Flies one run of the newest prediction again with full samples: `run` is
   * the run's own number, 0 for the main run. Asking for the same run of the
   * same prediction again answers the same object. Answers `undefined` when
   * there is no prediction, it has no such run, or it was superseded or
   * cancelled before the answer came. It can be asked while the prediction
   * is still gaining runs, and is answered between two of them.
   */
  full(run: number): Promise<PredictionRun | undefined>;
  /** Stops the prediction in flight, whose promise answers `undefined`. */
  cancel(): void;
  dispose(): void;
}

/**
 * Runs predictions in a web worker, off the page's own thread. The caller
 * makes the worker from this package's `./worker` entry, since how a worker
 * is built is the bundler's business.
 */
export function createPredictionClient(worker: WorkerLike): PredictionClient {
  let nextId = 1;
  /* The newest prediction. It stays after it is finished, so its runs can still be asked for in full. */
  let current:
    | {
        id: number;
        /** Absent once the prediction has been answered. */
        settle?: {
          resolve: (prediction: Prediction | undefined) => void;
          reject: (error: Error) => void;
        };
        onProgress?: (done: number, of: number) => void;
        onPartial?: (prediction: Prediction) => void;
        relay?: (message: unknown) => Promise<unknown>;
        latest: Prediction | undefined;
        fulls: Map<
          number,
          {
            promise: Promise<PredictionRun | undefined>;
            resolve: (run: PredictionRun | undefined) => void;
          }
        >;
      }
    | undefined;

  /* Answers everything still waiting on the newest prediction with nothing, and forgets it. */
  const drop = () => {
    current?.settle?.resolve(undefined);
    for (const waiting of current?.fulls.values() ?? [])
      waiting.resolve(undefined);
    current = undefined;
  };

  worker.addEventListener("message", ({ data }) => {
    if (!current || data.id !== current.id) return;
    if (data.type === "pilot-send") {
      const { id, ask } = data;
      const relay = current.relay;
      const answer = relay
        ? relay(data.message)
        : Promise.reject(new Error("the pilot has no relay"));
      answer.then(
        (value) =>
          worker.postMessage({ type: "pilot-answer", id, ask, answer: value }),
        (e: unknown) =>
          worker.postMessage({
            type: "pilot-answer",
            id,
            ask,
            error: e instanceof Error ? e.message : String(e),
          }),
      );
      return;
    }
    if (data.type === "progress") {
      current.onProgress?.(data.done, data.of);
      return;
    }
    if (data.type === "partial") {
      current.latest = {
        ...data.prediction,
        runs: [...(current.latest?.runs ?? []), ...data.runs],
      };
      current.onPartial?.(current.latest);
      return;
    }
    if (data.type === "run") {
      current.fulls.get(data.number)?.resolve(data.run);
      /* A run that could not be flown is not kept, so it can be asked for again. */
      if (!data.run) current.fulls.delete(data.number);
      return;
    }
    const settle = current.settle;
    current.settle = undefined;
    if (data.type === "result") {
      settle?.resolve(current.latest);
      return;
    }
    settle?.reject(new Error(data.message));
    drop();
  });

  const cancel = () => {
    if (!current) return;
    if (current.settle) worker.postMessage({ type: "cancel", id: current.id });
    drop();
  };

  return {
    predict({
      input,
      aeroModels,
      pilot,
      pilotSettings,
      relay,
      waitEnds,
      onProgress,
      onPartial,
    }) {
      cancel();
      const id = nextId++;
      return new Promise((resolve, reject) => {
        current = {
          id,
          settle: { resolve, reject },
          onProgress,
          onPartial,
          relay,
          latest: undefined,
          fulls: new Map(),
        };
        worker.postMessage({
          type: "predict",
          id,
          input,
          aeroModels,
          pilot,
          pilotSettings,
          ...(relay ? { relayed: true } : {}),
          ...(waitEnds?.length ? { waitEnds } : {}),
        });
      });
    },
    full(run) {
      if (!current) return Promise.resolve(undefined);
      const asked = current.fulls.get(run);
      if (asked) return asked.promise;
      let resolve: (run: PredictionRun | undefined) => void = () => {};
      const promise = new Promise<PredictionRun | undefined>((r) => {
        resolve = r;
      });
      current.fulls.set(run, { promise, resolve });
      worker.postMessage({ type: "full", id: current.id, run });
      return promise;
    },
    cancel,
    dispose() {
      drop();
      worker.terminate();
    },
  };
}
