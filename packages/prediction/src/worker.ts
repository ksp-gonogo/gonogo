import {
  type FlightSource,
  hydratePayload,
  setOrbitsBy,
  type WaitEnd,
} from "@ksp-gonogo/sitrep-sdk";
import { resolveAero } from "./aero/resolve";
import { type Balance, balanceOf } from "./balance";
import { closingRun } from "./closing";
import type { CoastAnswer, CoastAsk, CoastSource } from "./flightPaths";
import { framedRun } from "./framedRun";
import { cutTrack, flyRun, type PredictOptions, predict } from "./predict";
import type { AeroModel, Pilot, PilotLink } from "./providers";
import type {
  FramedRun,
  FrameSummary,
  Prediction,
  PredictionCraft,
  PredictionEphemeris,
  PredictionInput,
  PredictionRun,
  TrackPoint,
} from "./types";
import { placesSent, type SentPlaces } from "./writtenPlaces";

/**
 * A provider the worker loads for itself: the address of a module and the
 * name of the export that holds the provider. The module runs inside the
 * worker, so it reaches no page state.
 */
export interface ProviderModule {
  url: string;
  export: string;
}

/** A wait-end rule a page hands the worker: where to load it, which step kinds it ends and what its runs begin with. */
export interface WaitEndRef {
  /** The id of the registration, which the rule's relay messages carry. */
  id: string;
  steps: readonly string[];
  module: ProviderModule;
  settings?: unknown;
  /** True when the registration has a relay, so its runs are given a link to the page. */
  relayed?: boolean;
}

/** A flight source a page hands the worker: where to load it and what its runs begin with. */
export interface FlightSourceRef {
  /** The id of the registration, which the source's relay messages carry. */
  id: string;
  module: ProviderModule;
  settings?: unknown;
  /** True when the registration has a relay, so its runs are given a link to the page. */
  relayed?: boolean;
}

/** The aero model a page hands the worker: where to load it, and the data it flies this craft by. */
export interface AeroRef {
  module: ProviderModule;
  data: unknown;
}

/** A prediction asked for whole, with the craft, the plan and the settings it flies. */
interface PredictRequest {
  type: "predict";
  /** Echoed on every answer to this request. */
  id: number;
  input: PredictionInput;
  /** The aero model for a craft the game flies with a mod's aerodynamics, and what its registration built for this craft. */
  aero?: AeroRef;
  pilot?: ProviderModule;
  /** What the pilot's registration built from the Topics it reads, handed to each run it begins. */
  pilotSettings?: unknown;
  /** True when the pilot's registration has a relay, so its runs are given a link to the page. */
  relayed?: boolean;
  /** The wait-end rules of the plan's steps, each with the module that holds it and what its registration built. */
  waitEnds?: readonly WaitEndRef[];
  flightSources?: readonly FlightSourceRef[];
  /** True when the page has a propagation provider for the runs to ask. */
  pathed?: boolean;
  /** What the runs' sentences call whatever works out where a craft goes. */
  orbitsBy?: string;
  /** How many batches of drawn runs to fly after the main run. Absent flies the worker's own number. */
  batches?: number;
  /** Seconds of flight after which a run that has not ended otherwise stops as still flying. */
  maxTime?: number;
  /** Radians of true anomaly between two samples of a coast that keeps to its conic, in place of the spacing by height. Absent spaces every coast by height. */
  coastTurn?: number;
  /** What the worker's frame builder builds each run's frames from, for a page that holds frames in place of samples. Absent hands on every run whole. */
  frames?: unknown;
  /** The runs of the prediction to fly, by their own numbers, for a page that shares one prediction among workers. Absent flies them all. */
  runs?: readonly number[];
  /** True answers a `"partial"` as each run ends, in place of each batch. */
  asRunsEnd?: boolean;
  /** How many drawn runs to fly together. Absent flies a batch of them. */
  atOnce?: number;
  /** How many of the runs flown together to start before their first asks are sent. Absent starts every one first. */
  askAfter?: number;
  /** True answers `"track"` messages while the runs fly. */
  tracked?: boolean;
  /** Names the `"places"` whose bodies the input flies among, for an input sent with none of its own. */
  places?: number;
}

/** What a page asks the prediction worker. */
export type WorkerRequest =
  | PredictRequest
  | ({
      /** The part of a prediction request that is the same for every batch of its runs, for the worker to keep until the next one. */
      type: "hold";
      /** Names what is held, for the `"predict-held"` requests that fly it. */
      held: number;
    } & Pick<
      PredictRequest,
      | "input"
      | "aero"
      | "pilot"
      | "pilotSettings"
      | "waitEnds"
      | "flightSources"
      | "frames"
      | "places"
    >)
  | ({
      /** A `"predict"` whose craft, plan and settings are the ones the `"hold"` of the same `held` gave. */
      type: "predict-held";
      held: number;
    } & Omit<
      PredictRequest,
      | "type"
      | "input"
      | "aero"
      | "pilot"
      | "pilotSettings"
      | "waitEnds"
      | "flightSources"
      | "frames"
      | "places"
    >)
  | ({
      /** The provider's places of the bodies, for the worker to keep until the next ones and fly every input that names them among. */
      type: "places";
      key: number;
    } & Record<"bodies" | "analyticBodies", SentPlaces>)
  | { type: "cancel"; id: number }
  | {
      /** Asks for the craft's balance under an aero model, which only the worker can load. */
      type: "balance";
      id: number;
      craft: PredictionCraft;
      attack?: number;
      hangar?: boolean;
      aero?: AeroRef;
    }
  | {
      /** The page's answer to a pilot's `"pilot-send"`. */
      type: "pilot-answer";
      id: number;
      ask: number;
      answer?: unknown;
      /** Why the relay could not answer, in place of `answer`. */
      error?: string;
    }
  | {
      /** The page's answer to a `"paths-ask"`. */
      type: "paths-answer";
      id: number;
      ask: number;
      answers?: readonly (CoastAnswer | undefined)[];
    }
  | {
      /** Asks for one run of the prediction request `id` made, flown again with full samples. */
      type: "full";
      id: number;
      run: number;
    };

/**
 * What the prediction worker answers. A `"partial"` carries the runs flown
 * since the one before it and the rest of the prediction as it then stands:
 * the first has the main run, and each after it one batch of drawn runs, or
 * one run when the request asked for them as they end. `"track"` is a run
 * still flying, with its track so far cut to what a screen draws of it.
 * `"result"` follows the last of them. A cancelled request gets no result,
 * and a `"cancelled"` once its runs have closed.
 * `"run"` answers a `"full"` request with the run it asked for, or with
 * none when the prediction has no such run.
 */
export type WorkerResponse =
  | { type: "progress"; id: number; done: number; of: number }
  /** How many seconds of its flight one run has flown, and `ended` once it has finished. */
  | { type: "flown"; id: number; run: number; seconds: number; ended: boolean }
  | {
      type: "track";
      id: number;
      run: number;
      track: readonly TrackPoint[];
    }
  | {
      type: "partial";
      id: number;
      runs: readonly (PredictionRun | FramedRun)[];
      prediction: Omit<Prediction, "runs">;
    }
  | { type: "result"; id: number }
  | {
      type: "run";
      id: number;
      number: number;
      run: PredictionRun | FramedRun | undefined;
    }
  | { type: "error"; id: number; message: string }
  /** Answers a `"cancel"` once every run of the prediction it names has closed, after which the worker sends nothing more for it. */
  | { type: "cancelled"; id: number }
  | { type: "balance"; id: number; balance: Balance | undefined }
  | {
      /** A message a pilot run sends through its link, for the page's relay to answer with a `"pilot-answer"` of the same `ask`. */
      type: "pilot-send";
      id: number;
      ask: number;
      message: unknown;
    }
  | {
      /** Paths the runs want from the propagation provider, for the page to answer with a `"paths-answer"` of the same `ask`. */
      type: "paths-ask";
      id: number;
      ask: number;
      asks: readonly CoastAsk[];
    };

/** The least time in milliseconds between two tracks sent for one run. */
const TRACK_SPACING_MS = 500;
/* The most points of a track sent while its run flies: the main run is one clear line, and each drawn run one of many thin ones. */
const MAIN_TRACK_POINTS = 150;
const DRAWN_TRACK_POINTS = 48;

/* The module loader keeps each module it has loaded, so a provider is loaded once for the worker's life and a later prediction starts without loading it again. */
async function provider<T>(ref: ProviderModule): Promise<T> {
  const loaded: Record<string, T | undefined> = await import(
    /* @vite-ignore */ ref.url
  );
  const found = loaded[ref.export];
  if (!found) throw new Error(`${ref.url} has no export ${ref.export}`);
  return found;
}

/** Builds the frames of a run flown with full samples, from what the page's request gave in `frames`. */
export type RunFramer = (
  ask: unknown,
  run: PredictionRun,
) => { frames: readonly string[]; summary?: FrameSummary };

let framer: RunFramer | undefined;

/** Sets what builds the frames of a run for a request that asks for them. The app's worker entry sets it, since the frames are the app's. */
export function setRunFramer(build: RunFramer | undefined): void {
  framer = build;
}

/* Each sample cut to what a page reads of it, and a run with full samples given its frames. */
function framed(run: PredictionRun, ask: unknown): FramedRun {
  const build = framer;
  if (!build) throw new Error("no frame builder is set in this worker");
  return framedRun(run, (whole) => build(ask, whole));
}

/**
 * Answers the worker's requests through `post`. Requests run one at a time
 * in the order they arrive, and a cancel reaches the request it names
 * between two of its runs, as does a request for one of its runs in full,
 * which is also answered after the prediction has ended and until the next
 * one starts. `defaults` sets how many batches each prediction
 * flies, for a test that wants fewer.
 */
export function createRequestHandler(
  post: (response: WorkerResponse) => void,
  defaults: Pick<PredictOptions, "batches"> = {},
): (request: WorkerRequest) => void {
  const cancelled = new Set<number>();
  /* The predictions asked for and not yet ended. */
  const queued = new Set<number>();
  /* How many runs asked for in full are still flying, by the prediction each is of. */
  const fulls = new Map<number, number>();
  /* Tells the page a cancelled prediction has closed its last run, once neither it nor a run of it asked for in full is still flying. */
  const ended = (id: number) => {
    if (queued.has(id) || fulls.has(id)) return;
    if (cancelled.delete(id)) post({ type: "cancelled", id });
  };
  /* The pilot messages waiting on the page, by ask number. */
  let nextAsk = 1;
  const waiting = new Map<
    number,
    {
      id: number;
      resolve: (answer: unknown) => void;
      reject: (error: Error) => void;
    }
  >();
  const linkFor = (id: number): PilotLink => ({
    send: (message) =>
      new Promise((resolve, reject) => {
        const ask = nextAsk++;
        if (cancelled.has(id)) {
          /* What a run sends as it closes is still sent, so it can let go of what it holds outside the app. Nothing waits for its answer, and nothing else a cancelled run sends leaves the worker. */
          if (closingRun.now) post({ type: "pilot-send", id, ask, message });
          reject(new Error("the prediction was cancelled"));
          return;
        }
        waiting.set(ask, { id, resolve, reject });
        post({ type: "pilot-send", id, ask, message });
      }),
  });
  const pathsWaiting = new Map<
    number,
    {
      id: number;
      resolve: (
        answers: readonly (CoastAnswer | undefined)[] | undefined,
      ) => void;
    }
  >();
  const pathsFor = (id: number): CoastSource => ({
    paths: (asks) =>
      new Promise((resolve) => {
        if (cancelled.has(id)) {
          resolve(undefined);
          return;
        }
        const ask = nextAsk++;
        pathsWaiting.set(ask, { id, resolve });
        post({ type: "paths-ask", id, ask, asks });
      }),
  });
  /* A wait-end rule's messages reach the page through the same link, tagged with the registration they are for. */
  const waitEndLink = (id: number, rule: string): PilotLink => ({
    send: (message) => linkFor(id).send({ waitEnd: rule, message }),
  });
  /* A flight source's messages are tagged the same way. */
  const flightSourceLink = (id: number, source: string): PilotLink => ({
    send: (message) => linkFor(id).send({ flightSource: source, message }),
  });
  let queue: Promise<void> = Promise.resolve();
  /* The newest request to have started, kept after it ends so that its runs can still be asked for in full. */
  let latest:
    | {
        id: number;
        input: PredictionInput;
        /** The request's frame ask, its values restored, when it asked for frames. */
        frames?: { ask: unknown };
        options: Pick<
          PredictOptions,
          | "aero"
          | "aeroData"
          | "pilot"
          | "pilotSettings"
          | "link"
          | "paths"
          | "batches"
          | "maxTime"
          | "coastTurn"
          | "waitEnds"
          | "flightSources"
        >;
      }
    | undefined;

  /* Flown as soon as it is asked, between two runs of a prediction still flying, so the answer does not wait for the rest of them. */
  const full = async (id: number, number: number): Promise<void> => {
    if (latest?.id !== id) {
      post({ type: "run", id, number, run: undefined });
      return;
    }
    const { input, options, frames } = latest;
    fulls.set(id, (fulls.get(id) ?? 0) + 1);
    try {
      const run = await flyRun(input, number, {
        ...options,
        cancelled: () => cancelled.has(id),
      });
      post({
        type: "run",
        id,
        number,
        run: run && frames ? framed(run, frames.ask) : run,
      });
    } catch {
      post({ type: "run", id, number, run: undefined });
    } finally {
      const left = (fulls.get(id) ?? 1) - 1;
      if (left > 0) fulls.set(id, left);
      else fulls.delete(id);
      ended(id);
    }
  };

  const run = async (
    request: PredictRequest,
    restored?: { ask: unknown },
  ): Promise<void> => {
    const { id } = request;
    try {
      if (cancelled.has(id)) return;
      setOrbitsBy(request.orbitsBy);
      const sent = new Set<PredictionRun>();
      /* When each run's track was last sent. */
      const trackedAt = new Map<number, number>();
      const sendTrack = (run: number, track: readonly TrackPoint[]) => {
        const now = performance.now();
        if (now - (trackedAt.get(run) ?? -TRACK_SPACING_MS) < TRACK_SPACING_MS)
          return;
        trackedAt.set(run, now);
        const most = run === 0 ? MAIN_TRACK_POINTS : DRAWN_TRACK_POINTS;
        post({
          type: "track",
          id,
          run,
          track: cutTrack(track.slice(), most),
        });
      };
      const loaded = {
        ...defaults,
        ...(request.aero
          ? {
              aero: await provider<AeroModel>(request.aero.module),
              aeroData: request.aero.data,
            }
          : {}),
        pilot: request.pilot ? await provider<Pilot>(request.pilot) : undefined,
        pilotSettings: request.pilotSettings,
        ...(request.batches === undefined ? {} : { batches: request.batches }),
        ...(request.maxTime === undefined ? {} : { maxTime: request.maxTime }),
        ...(request.coastTurn === undefined
          ? {}
          : { coastTurn: request.coastTurn }),
        ...(request.relayed ? { link: linkFor(id) } : {}),
        ...(request.pathed ? { paths: pathsFor(id) } : {}),
        waitEnds: await Promise.all(
          (request.waitEnds ?? []).map(async (ref) => ({
            steps: new Set(ref.steps),
            provider: await provider<WaitEnd>(ref.module),
            settings: ref.settings,
            ...(ref.relayed ? { link: waitEndLink(id, ref.id) } : {}),
          })),
        ),
        flightSources: await Promise.all(
          (request.flightSources ?? []).map(async (ref) => ({
            provider: await provider<FlightSource>(ref.module),
            settings: ref.settings,
            ...(ref.relayed ? { link: flightSourceLink(id, ref.id) } : {}),
          })),
        ),
      };
      /* The ask crossed a structured clone, which strips each value of its methods. */
      const frames =
        restored ??
        (request.frames === undefined
          ? undefined
          : { ask: hydratePayload(request.frames) });
      latest = {
        id,
        input: request.input,
        ...(frames ? { frames } : {}),
        options: loaded,
      };
      const options: PredictOptions = {
        ...loaded,
        ...(request.runs ? { runs: request.runs } : {}),
        ...(request.asRunsEnd ? { asRunsEnd: true } : {}),
        ...(request.atOnce === undefined ? {} : { atOnce: request.atOnce }),
        ...(request.askAfter === undefined
          ? {}
          : { askAfter: request.askAfter }),
        cancelled: () => cancelled.has(id),
        onProgress: (done, of) => post({ type: "progress", id, done, of }),
        onFlown: (run, seconds, ended, track) => {
          post({ type: "flown", id, run, seconds, ended });
          if (request.tracked && !ended && track?.length) sendTrack(run, track);
        },
        onPartial: ({ runs, ...prediction }) => {
          const fresh = runs.filter((r) => !sent.has(r));
          post({
            type: "partial",
            id,
            runs: frames ? fresh.map((r) => framed(r, frames.ask)) : fresh,
            prediction,
          });
          for (const r of fresh) sent.add(r);
        },
      };
      const prediction = await predict(request.input, options);
      if (prediction) post({ type: "result", id });
    } catch (e) {
      if (cancelled.has(id)) return;
      post({
        type: "error",
        id,
        message: e instanceof Error ? e.message : String(e),
      });
    } finally {
      queued.delete(id);
      /* Told once its runs have closed, so the page knows when it has heard the last of them. */
      ended(id);
    }
  };

  /* What the newest `"hold"` gave, with its frame ask restored once for every request that flies it. */
  let held:
    | {
        key: number;
        body: Pick<PredictRequest, "input"> & Partial<PredictRequest>;
        frames?: { ask: unknown };
      }
    | undefined;

  /* What the newest `"places"` gave. */
  let places:
    | ({ key: number } & Pick<PredictionEphemeris, "bodies" | "analyticBodies">)
    | undefined;
  /* The input among the places it names, `undefined` where the worker does not hold them. */
  const among = (
    input: PredictionInput,
    key: number | undefined,
  ): PredictionInput | undefined => {
    if (key === undefined) return input;
    const ephemeris = input.system?.ephemeris;
    if (!input.system || !ephemeris || places?.key !== key) return undefined;
    return {
      ...input,
      system: {
        ...input.system,
        ephemeris: {
          ...ephemeris,
          bodies: places.bodies,
          analyticBodies: places.analyticBodies,
        },
      },
    };
  };

  return (request) => {
    if (request.type === "places") {
      places = {
        key: request.key,
        bodies: placesSent(request.bodies),
        analyticBodies: placesSent(request.analyticBodies),
      };
      return;
    }
    if (request.type === "hold") {
      const { type: _type, held: key, places: placesKey, ...sent } = request;
      const input = among(sent.input, placesKey);
      if (!input) {
        held = undefined;
        return;
      }
      const body = { ...sent, input };
      held = {
        key,
        body,
        ...(body.frames === undefined
          ? {}
          : { frames: { ask: hydratePayload(body.frames) } }),
      };
      return;
    }
    if (request.type === "cancel") {
      /* A prediction that has ended, with no run of it asked for in full still flying, has no runs left to close, so the page is told at once. */
      cancelled.add(request.id);
      ended(request.id);
      /* The page answers only the prediction it is waiting on, so a message sent before the cancel reached it would hold the cancelled runs, and every request queued behind them, for good. */
      for (const [ask, pending] of waiting) {
        if (pending.id !== request.id) continue;
        waiting.delete(ask);
        pending.reject(new Error("the prediction was cancelled"));
      }
      for (const [ask, pending] of pathsWaiting) {
        if (pending.id !== request.id) continue;
        pathsWaiting.delete(ask);
        pending.resolve(undefined);
      }
      return;
    }
    if (request.type === "paths-answer") {
      const pending = pathsWaiting.get(request.ask);
      pathsWaiting.delete(request.ask);
      pending?.resolve(request.answers);
      return;
    }
    if (request.type === "pilot-answer") {
      const pending = waiting.get(request.ask);
      waiting.delete(request.ask);
      if (request.error !== undefined)
        pending?.reject(new Error(request.error));
      else pending?.resolve(request.answer);
      return;
    }
    if (request.type === "balance") {
      queue = queue.then(async () => {
        try {
          const model = request.aero
            ? await provider<AeroModel>(request.aero.module)
            : undefined;
          const found = resolveAero(request.craft.aerodynamics, model);
          post({
            type: "balance",
            id: request.id,
            balance: found
              ? balanceOf(request.craft, request.attack, request.hangar, {
                  model: found,
                  data: request.aero?.data,
                })
              : undefined,
          });
        } catch (e) {
          post({
            type: "error",
            id: request.id,
            message: e instanceof Error ? e.message : String(e),
          });
        }
      });
      return;
    }
    if (request.type === "full") {
      void full(request.id, request.run);
      return;
    }
    queued.add(request.id);
    if (request.type === "predict") {
      const input = among(request.input, request.places);
      if (!input) {
        queued.delete(request.id);
        post({
          type: "error",
          id: request.id,
          message:
            "the worker does not hold the places this prediction flies among",
        });
        return;
      }
      queue = queue.then(() => run({ ...request, input }));
      return;
    }
    const { type: _type, held: key, ...asked } = request;
    const kept = held;
    if (kept === undefined || kept.key !== key) {
      queued.delete(request.id);
      post({
        type: "error",
        id: request.id,
        message: "the worker does not hold this prediction's request",
      });
      return;
    }
    queue = queue.then(() =>
      run({ ...kept.body, ...asked, type: "predict" }, kept.frames),
    );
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
