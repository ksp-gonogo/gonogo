import type { Prediction, PredictionInput } from "./types";
import type { ProviderModule, WorkerRequest, WorkerResponse } from "./worker";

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
  onProgress?: (done: number, of: number) => void;
}

/** A prediction worker as a page holds it. Made by {@link createPredictionClient}. */
export interface PredictionClient {
  /**
   * Predicts in the worker. A newer call supersedes the one before it: the
   * older prediction is cancelled and its promise answers `undefined`.
   */
  predict(request: PredictionRequest): Promise<Prediction | undefined>;
  dispose(): void;
}

/**
 * Runs predictions in a web worker, off the page's own thread. The caller
 * makes the worker from this package's `./worker` entry, since how a worker
 * is built is the bundler's business.
 */
export function createPredictionClient(worker: WorkerLike): PredictionClient {
  let nextId = 1;
  let current:
    | {
        id: number;
        resolve: (prediction: Prediction | undefined) => void;
        reject: (error: Error) => void;
        onProgress?: (done: number, of: number) => void;
      }
    | undefined;

  worker.addEventListener("message", ({ data }) => {
    if (!current || data.id !== current.id) return;
    if (data.type === "progress") {
      current.onProgress?.(data.done, data.of);
      return;
    }
    const pending = current;
    current = undefined;
    if (data.type === "result") pending.resolve(data.prediction);
    else pending.reject(new Error(data.message));
  });

  return {
    predict({ input, aeroModels, pilot, onProgress }) {
      if (current) {
        worker.postMessage({ type: "cancel", id: current.id });
        current.resolve(undefined);
      }
      const id = nextId++;
      return new Promise((resolve, reject) => {
        current = { id, resolve, reject, onProgress };
        worker.postMessage({ type: "predict", id, input, aeroModels, pilot });
      });
    },
    dispose() {
      current?.resolve(undefined);
      current = undefined;
      worker.terminate();
    },
  };
}
