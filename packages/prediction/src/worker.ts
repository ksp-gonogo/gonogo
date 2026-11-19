import { type PredictOptions, predict } from "./predict";
import type { AeroModel, Pilot } from "./providers";
import type { Prediction, PredictionInput } from "./types";

/**
 * A provider the worker loads for itself: the address of a module and the
 * name of the export that holds the provider. The module runs inside the
 * worker, so it reaches no page state.
 */
export interface ProviderModule {
  url: string;
  export: string;
}

/** What a page asks the prediction worker. */
export type WorkerRequest =
  | {
      type: "predict";
      /** Echoed on every answer to this request. */
      id: number;
      input: PredictionInput;
      aeroModels?: readonly ProviderModule[];
      pilot?: ProviderModule;
    }
  | { type: "cancel"; id: number };

/** What the prediction worker answers. A cancelled request gets no result. */
export type WorkerResponse =
  | { type: "progress"; id: number; done: number; of: number }
  | { type: "result"; id: number; prediction: Prediction }
  | { type: "error"; id: number; message: string };

async function provider<T>(ref: ProviderModule): Promise<T> {
  const loaded: Record<string, T | undefined> = await import(
    /* @vite-ignore */ ref.url
  );
  const found = loaded[ref.export];
  if (!found) throw new Error(`${ref.url} has no export ${ref.export}`);
  return found;
}

/**
 * Answers the worker's requests through `post`. Requests run one at a time
 * in the order they arrive, and a cancel reaches the request it names
 * between two of its runs.
 */
export function createRequestHandler(
  post: (response: WorkerResponse) => void,
): (request: WorkerRequest) => void {
  const cancelled = new Set<number>();
  let queue: Promise<void> = Promise.resolve();

  const run = async (
    request: Extract<WorkerRequest, { type: "predict" }>,
  ): Promise<void> => {
    const { id } = request;
    try {
      if (cancelled.has(id)) return;
      const options: PredictOptions = {
        aeroModels: await Promise.all(
          (request.aeroModels ?? []).map((ref) => provider<AeroModel>(ref)),
        ),
        pilot: request.pilot ? await provider<Pilot>(request.pilot) : undefined,
        cancelled: () => cancelled.has(id),
        onProgress: (done, of) => post({ type: "progress", id, done, of }),
      };
      const prediction = await predict(request.input, options);
      if (prediction) post({ type: "result", id, prediction });
    } catch (e) {
      post({
        type: "error",
        id,
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      cancelled.delete(id);
    }
  };

  return (request) => {
    if (request.type === "cancel") {
      cancelled.add(request.id);
      return;
    }
    queue = queue.then(() => run(request));
  };
}

/*
 * Inside a worker this module answers the page's messages. Anywhere else it
 * only exports, so a test can drive the handler directly.
 */
if (
  typeof WorkerGlobalScope !== "undefined" &&
  self instanceof WorkerGlobalScope
) {
  const handle = createRequestHandler((response) => postMessage(response));
  addEventListener("message", (event: MessageEvent<WorkerRequest>) =>
    handle(event.data),
  );
}
