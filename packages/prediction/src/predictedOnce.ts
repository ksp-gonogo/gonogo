import { orbitsBy } from "@ksp-gonogo/sitrep-sdk";
import { bytesAsDigest, bytesOf } from "./bytesDigest";
import type {
  FramedRequest,
  PredictionClient,
  PredictionRequest,
} from "./client";
import type { FramedRun, Prediction, PredictionRun } from "./types";

/**
 * The most finished predictions kept, the oldest let go first: three plan
 * states, each as up to three predictions, its first flight, its flight again
 * down to the ground where the runs came down, and its flight again at the
 * link's rate.
 */
export const MOST_PREDICTIONS_KEPT = 9;

type AnyRequest = PredictionRequest | FramedRequest;
type AnyPrediction = Prediction<PredictionRun | FramedRun>;

/* Each path source is told apart by a number, since a prediction is the same only from the same source. */
const sourceIds = new WeakMap<object, number>();
let nextSourceId = 1;

function sourceId(source: object | undefined): number {
  if (!source) return 0;
  let id = sourceIds.get(source);
  if (id === undefined) {
    id = nextSourceId++;
    sourceIds.set(source, id);
  }
  return id;
}

/**
 * What a request is kept under, or `undefined` for one that is never kept:
 * a request whose pilot or rules send to the game through `relay` may be
 * answered differently the next time it is asked, unless the registrations
 * behind the relay each gave a `relayKey` that sums its answers up. The key holds everything
 * the request carries (the plan's steps and inputs, the craft, the pilot's,
 * rules' and sources' modules and settings, the aero data), the path source,
 * and which propagation provider is elected, since the same source answers
 * by whichever is.
 */
export function keyOf(
  request: AnyRequest,
): { key: string; bytes: Uint8Array[] } | undefined {
  if (request.relay && request.relayKey === undefined) return undefined;
  const { onPartial, onProgress, onFlown, relay, paths, ...asked } = request;
  const bytes: Uint8Array[] = [];
  const key = JSON.stringify(
    [sourceId(paths), orbitsBy(), asked],
    (_k, value) => {
      if (ArrayBuffer.isView(value)) bytes.push(bytesOf(value));
      return bytesAsDigest(value);
    },
  );
  return { key, bytes };
}

/* The digest stands in for the bytes in the key, so a kept prediction is taken only once its byte arrays are found equal too. */
function sameBytes(a: readonly Uint8Array[], b: readonly Uint8Array[]) {
  return (
    a.length === b.length &&
    a.every(
      (x, i) => x.length === b[i].length && x.every((v, j) => v === b[i][j]),
    )
  );
}

/* Only a prediction that flew every run it planned, none of them refused, is the whole answer to its request. */
function whole(prediction: AnyPrediction): boolean {
  return (
    prediction.runs.length === prediction.planned &&
    prediction.runs.every((r) => r.refused === undefined)
  );
}

/**
 * `client` answering a request it has already answered whole from the
 * prediction it gave then, without flying it again. A prediction is a function
 * of its request and of the paths its source gives, which are the same for the
 * same ask, so the kept prediction is the one flying it again would give. A
 * prediction that was cut short, refused a run, or asked the game through a
 * relay is not kept.
 */
export function predictedOnce(client: PredictionClient): PredictionClient {
  const kept = new Map<
    string,
    { request: AnyRequest; bytes: Uint8Array[]; prediction: AnyPrediction }
  >();
  /* The request last answered from what was kept: the client itself holds an older one, so a run asked for in full has it fly this one first. */
  let answered: AnyRequest | undefined;

  const predict = (request: AnyRequest): Promise<AnyPrediction | undefined> => {
    const keyed = keyOf(request);
    const key = keyed?.key;
    const found = key === undefined ? undefined : kept.get(key);
    const had =
      found && keyed && sameBytes(found.bytes, keyed.bytes) ? found : undefined;
    if (key !== undefined && had) {
      client.cancel();
      kept.delete(key);
      kept.set(key, had);
      answered = request;
      request.onPartial?.(had.prediction as never);
      return Promise.resolve(had.prediction);
    }
    answered = undefined;
    const flown = client.predict(request as FramedRequest) as Promise<
      AnyPrediction | undefined
    >;
    if (key !== undefined)
      void flown.then(
        (prediction) => {
          if (!prediction || !whole(prediction)) return;
          kept.set(key, { request, bytes: keyed?.bytes ?? [], prediction });
          if (kept.size > MOST_PREDICTIONS_KEPT) {
            const oldest = kept.keys().next().value;
            if (oldest !== undefined) kept.delete(oldest);
          }
        },
        () => undefined,
      );
    return flown;
  };

  return {
    predict: predict as PredictionClient["predict"],
    full(run) {
      if (answered) {
        const { onPartial, onProgress, onFlown, ...again } = answered;
        answered = undefined;
        /* The client flies the request again in the background, so the run is flown from the same input as the rest of what was shown. */
        void client.predict(again as FramedRequest).catch(() => undefined);
      }
      return client.full(run);
    },
    balance: (request) => client.balance(request),
    cancel() {
      answered = undefined;
      client.cancel();
    },
    dispose() {
      kept.clear();
      answered = undefined;
      client.dispose();
    },
  };
}
