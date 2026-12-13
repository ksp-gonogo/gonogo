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

/**
 * The most the kept predictions may weigh together, by {@link weightOf}. A
 * long flight's prediction weighs tens of millions, so fewer of those are kept
 * than {@link MOST_PREDICTIONS_KEPT}. The newest is kept whatever it weighs,
 * since the screen showing it holds it anyway.
 */
export const MOST_WEIGHT_KEPT = 80_000_000;

/* An array of objects longer than this is weighed by this many of them, evenly spaced. */
const WEIGHED_OF_A_LIST = 32;

/**
 * Roughly the memory `value` holds, in bytes: a string's length, eight for a
 * number, and the sum of what an object or a list holds. A long list of
 * objects is weighed from a few of them, so a prediction of hundreds of
 * thousands of samples is weighed without reading each.
 */
export function weightOf(value: unknown): number {
  if (typeof value === "string") return value.length;
  if (typeof value !== "object" || value === null) return 8;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (!Array.isArray(value)) {
    let sum = 16;
    for (const key in value)
      sum += 8 + weightOf((value as Record<string, unknown>)[key]);
    return sum;
  }
  let sum = 16;
  if (value.length <= WEIGHED_OF_A_LIST || typeof value[0] !== "object") {
    for (const item of value) sum += weightOf(item);
    return sum;
  }
  const every = value.length / WEIGHED_OF_A_LIST;
  for (let i = 0; i < WEIGHED_OF_A_LIST; i += 1)
    sum += weightOf(value[Math.floor(i * every)]) * every;
  return sum;
}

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
): { key: string; bytes: Uint8Array[]; places: string[] } | undefined {
  if (request.relay && request.relayKey === undefined) return undefined;
  const { onPartial, onProgress, onFlown, relay, paths, ...asked } = request;
  const bytes: Uint8Array[] = [];
  const places: string[] = [];
  const ephemeris = asked.input.system?.ephemeris;
  const key = JSON.stringify(
    [sourceId(paths), orbitsBy(), asked],
    (_k, value) => {
      if (ArrayBuffer.isView(value)) bytes.push(bytesOf(value));
      if (
        ephemeris &&
        value !== null &&
        (value === ephemeris.bodies || value === ephemeris.analyticBodies)
      ) {
        const written = writtenPlaces(value);
        places.push(written.text);
        return written.digest;
      }
      return bytesAsDigest(value);
    },
  );
  return { key, bytes, places };
}

/*
 * The provider's places of the bodies are megabytes written out, and the same
 * answer is flown among by every prediction made while it holds, so each
 * answer is written once and stands in the key as its length and a digest. A
 * kept prediction is taken only once the places are found equal too.
 */
const placesWritten = new WeakMap<object, { text: string; digest: string }>();

function writtenPlaces(places: object): { text: string; digest: string } {
  const had = placesWritten.get(places);
  if (had) return had;
  const text = JSON.stringify(places);
  let a = 0x811c9dc5;
  let b = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193);
    b = Math.imul(b ^ code, 0x85ebca6b) ^ (b >>> 13);
  }
  const written = {
    text,
    digest: `places:${text.length}:${(a >>> 0).toString(36)}:${(b >>> 0).toString(36)}`,
  };
  placesWritten.set(places, written);
  return written;
}

function samePlaces(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((text, i) => text === b[i]);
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
    {
      request: AnyRequest;
      bytes: Uint8Array[];
      places: string[];
      prediction: AnyPrediction;
      weight: number;
    }
  >();
  let weight = 0;
  /* The request last answered from what was kept: the client itself holds an older one, so a run asked for in full has it fly this one first. */
  let answered: AnyRequest | undefined;

  const predict = (request: AnyRequest): Promise<AnyPrediction | undefined> => {
    const keyed = keyOf(request);
    const key = keyed?.key;
    const found = key === undefined ? undefined : kept.get(key);
    const had =
      found &&
      keyed &&
      sameBytes(found.bytes, keyed.bytes) &&
      samePlaces(found.places, keyed.places)
        ? found
        : undefined;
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
          const bytes = keyed?.bytes ?? [];
          const weighs =
            weightOf(prediction) +
            bytes.reduce((sum, held) => sum + held.length, 0);
          weight += weighs - (kept.get(key)?.weight ?? 0);
          kept.delete(key);
          kept.set(key, {
            request,
            bytes,
            places: keyed?.places ?? [],
            prediction,
            weight: weighs,
          });
          while (
            kept.size > MOST_PREDICTIONS_KEPT ||
            (kept.size > 1 && weight > MOST_WEIGHT_KEPT)
          ) {
            const [oldest, gone] = kept.entries().next().value ?? [];
            if (oldest === undefined || gone === undefined) break;
            kept.delete(oldest);
            weight -= gone.weight;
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
      weight = 0;
      answered = undefined;
      client.dispose();
    },
  };
}
