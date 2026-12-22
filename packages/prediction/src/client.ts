import { orbitsBy } from "@ksp-gonogo/sitrep-sdk";
import type { Balance } from "./balance";
import type { CoastSource } from "./flightPaths";
import type {
  FramedRun,
  Prediction,
  PredictionCraft,
  PredictionInput,
  PredictionRun,
  TrackPoint,
} from "./types";
import type {
  AeroRef,
  FlightSourceRef,
  ProviderModule,
  WaitEndRef,
  WorkerRequest,
  WorkerResponse,
} from "./worker";
import { placesToSend } from "./writtenPlaces";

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
  /** The aero model for a craft the game flies with a mod's aerodynamics, and the data its registration built for this craft. */
  aero?: AeroRef;
  pilot?: ProviderModule;
  /** What the pilot's registration built from the Topics it reads, handed to each run it begins. */
  pilotSettings?: unknown;
  /** The relay that answers what the runs of the pilot and of the wait-end rules send. */
  relay?: (message: unknown) => Promise<unknown>;
  /** What `relay` answers, summed up: a prediction asked again with the same `relayKey` and everything else the same is the same prediction. Absent with a `relay` means each prediction is flown anew. */
  relayKey?: string;
  /** The wait-end rules of the plan's steps. */
  waitEnds?: readonly WaitEndRef[];
  /** The flight sources Uplinks add. */
  flightSources?: readonly FlightSourceRef[];
  /** The propagation provider the runs ask at each coast and burn in vacuum. */
  paths?: CoastSource;
  /** How many batches of drawn runs to fly after the main run. Absent flies the worker's own number, and 0 flies the main run alone. */
  batches?: number;
  /** Seconds of flight after which a run that has not ended otherwise stops as still flying. */
  maxTime?: number;
  /** Radians of true anomaly between two samples of a coast that keeps to its conic, in place of the spacing by height. Absent spaces every coast by height. */
  coastTurn?: number;
  /** The runs to fly, by their own numbers, 0 for the main run. Absent flies them all. The answer then holds these runs alone, in the order asked. */
  runs?: readonly number[];
  onProgress?: (done: number, of: number) => void;
  /** Called as each run flies, with the run's number and its seconds of flight so far, and once more with `ended` true when it has finished. */
  onFlown?: (run: number, seconds: number, ended: boolean) => void;
  /** Called with the prediction so far: after its main run, then after each batch of drawn runs, or after each of them with `asRunsEnd`. */
  onPartial?: (prediction: Prediction) => void;
  /** True hands the prediction on as each run ends, with the runs in the order of their numbers. The finished prediction is the same either way. */
  asRunsEnd?: boolean;
  /** How many drawn runs fly together. Absent flies a batch of them. The finished prediction is the same either way. */
  atOnce?: number;
  /** How many of the runs that fly together are started before their first asks are sent to the provider, the rest starting one at a time while a request is with it. Absent starts every one first. The finished prediction is the same either way. */
  askAfter?: number;
  /** Called while a run flies, with its track so far cut to what a screen draws of it, at most twice a second for each run. */
  onTrack?: (run: number, track: readonly TrackPoint[]) => void;
  /**
   * Given by a caller whose requests differ only in `runs` and in what they
   * call back, as the batches of one prediction do: the same object on each
   * of them. The worker is then sent the craft, the plan and the settings
   * once, and each later request as its runs alone.
   */
  sharedAs?: object;
}

/** A {@link PredictionRequest} answered with {@link FramedRun}s: `frames` is what the worker's frame builder builds each run's frames from, and must survive a structured clone. */
export interface FramedRequest extends Omit<PredictionRequest, "onPartial"> {
  frames: unknown;
  onPartial?: (prediction: Prediction<FramedRun>) => void;
}

/** What {@link PredictionClient.balance} asks. */
export interface BalanceRequest {
  craft: PredictionCraft;
  /** Degrees of angle of attack the lift is read at. Absent reads {@link balanceOf}'s own. */
  attack?: number;
  hangar?: boolean;
  aero?: AeroRef;
}

type AnyRun = PredictionRun | FramedRun;

/** The longest a disposed client keeps its worker for the runs of a cancelled prediction to close. */
const CLOSING_MILLISECONDS = 2_000;

/** A prediction worker as a page holds it. Made by {@link createPredictionClient}. */
export interface PredictionClient {
  /**
   * Predicts in the worker. A newer call supersedes the one before it: the
   * older prediction is cancelled and its promise answers `undefined`.
   */
  predict(request: PredictionRequest): Promise<Prediction | undefined>;
  /** As {@link PredictionClient.predict}, with each run handed on as frames in place of its samples. */
  predict(request: FramedRequest): Promise<Prediction<FramedRun> | undefined>;
  /**
   * Flies one run of the newest prediction again with full samples: `run` is
   * the run's own number, 0 for the main run. Asking for the same run of the
   * same prediction again answers the same object. Answers `undefined` when
   * there is no prediction, it has no such run, or it was superseded or
   * cancelled before the answer came. It can be asked while the prediction
   * is still gaining runs, and is answered between two of them.
   */
  full(run: number): Promise<PredictionRun | FramedRun | undefined>;
  /**
   * The craft's balance under the aero model that flies it, worked out in the
   * worker because a mod's model loads only there. Answers `undefined` when
   * no model flies the craft or the worker could not answer.
   */
  balance(request: BalanceRequest): Promise<Balance | undefined>;
  /** Stops the prediction in flight, whose promise answers `undefined`. */
  cancel(): void;
  dispose(): void;
}

/** A {@link PredictionClient} that can be sent a request ahead of the runs it will be asked to fly. */
export interface HoldingPredictionClient extends PredictionClient {
  /** Sends the worker what `request` shares under its `sharedAs`, unless the worker holds it already. Does nothing for a request with no `sharedAs`. */
  hold(request: PredictionRequest | FramedRequest): void;
}

/**
 * Runs predictions in a web worker, off the page's own thread. The caller
 * makes the worker from this package's `./worker` entry, since how a worker
 * is built is the bundler's business.
 */
export function createPredictionClient(
  worker: WorkerLike,
): HoldingPredictionClient {
  let nextId = 1;
  /* The newest prediction. It stays after it is finished, so its runs can still be asked for in full. */
  let current:
    | {
        id: number;
        /** Absent once the prediction has been answered. */
        settle?: {
          resolve: (prediction: Prediction<AnyRun> | undefined) => void;
          reject: (error: Error) => void;
        };
        onProgress?: (done: number, of: number) => void;
        onFlown?: (run: number, seconds: number, ended: boolean) => void;
        onPartial?: (prediction: Prediction<AnyRun>) => void;
        asRunsEnd?: boolean;
        onTrack?: (run: number, track: readonly TrackPoint[]) => void;
        relay?: (message: unknown) => Promise<unknown>;
        paths?: CoastSource;
        /** Aborted once the prediction is forgotten, for the asks of its paths still waiting to be sent. */
        withdrawn: AbortController;
        latest: Prediction<AnyRun> | undefined;
        fulls: Map<
          number,
          {
            promise: Promise<AnyRun | undefined>;
            resolve: (run: AnyRun | undefined) => void;
            /** Set once the worker has answered it. */
            answered?: boolean;
          }
        >;
      }
    | undefined;

  /* Answers everything still waiting on the newest prediction with nothing, and forgets it. */
  const drop = () => {
    current?.settle?.resolve(undefined);
    for (const waiting of current?.fulls.values() ?? [])
      waiting.resolve(undefined);
    current?.withdrawn.abort();
    current = undefined;
  };

  /*
   * The relays of the predictions cancelled while they flew, by prediction
   * id, kept until the worker says their runs have closed. A run closing
   * after the cancel sends through its link to let go of what it holds
   * outside the app, and that message is still relayed.
   */
  const closing = new Map<number, (message: unknown) => Promise<unknown>>();
  let disposed = false;

  /* Balance questions waiting on the worker, by request id. */
  const balances = new Map<number, (balance: Balance | undefined) => void>();

  worker.addEventListener("message", ({ data }) => {
    if (
      data.type === "balance" ||
      (data.type === "error" && balances.has(data.id))
    ) {
      const answer = balances.get(data.id);
      balances.delete(data.id);
      answer?.(data.type === "balance" ? data.balance : undefined);
      return;
    }
    if (data.type === "cancelled") {
      closing.delete(data.id);
      if (disposed && closing.size === 0) worker.terminate();
      return;
    }
    const leaving = closing.get(data.id);
    if (leaving && data.type === "pilot-send") {
      /* Nothing waits for the answer, and a relay that fails has nobody to tell. */
      leaving(data.message).catch(() => {});
      return;
    }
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
    if (data.type === "paths-ask") {
      const { id, ask } = data;
      const asked = current.paths
        ? current.paths.paths(data.asks, current.withdrawn.signal)
        : Promise.resolve(undefined);
      asked.then(
        (answers) =>
          worker.postMessage({
            type: "paths-answer",
            id,
            ask,
            ...(answers ? { answers } : {}),
          }),
        () => worker.postMessage({ type: "paths-answer", id, ask }),
      );
      return;
    }
    if (data.type === "progress") {
      current.onProgress?.(data.done, data.of);
      return;
    }
    if (data.type === "flown") {
      current.onFlown?.(data.run, data.seconds, data.ended);
      return;
    }
    if (data.type === "track") {
      current.onTrack?.(data.run, data.track);
      return;
    }
    if (data.type === "partial") {
      const runs = [...(current.latest?.runs ?? []), ...data.runs];
      if (current.asRunsEnd) runs.sort((a, b) => (a.run ?? 0) - (b.run ?? 0));
      current.latest = { ...data.prediction, runs };
      current.onPartial?.(current.latest);
      return;
    }
    if (data.type === "run") {
      const asked = current.fulls.get(data.number);
      if (asked) asked.answered = true;
      asked?.resolve(data.run);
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

  /*
   * What the worker holds of the newest shared request. Each message to a
   * worker is copied on the page's own thread, and a request holds the whole
   * craft, plan and system, so a prediction of a dozen batches sent whole
   * each time is a dozen such copies.
   */
  let held: { sharedAs: object; key: number } | undefined;
  let nextHeld = 1;
  /*
   * The provider's places of the bodies the worker holds. They are nearly all
   * of a request written out, and one answer of the provider is flown among
   * by every prediction made while it holds, so the worker is sent each
   * answer once and every input that flies among it with none of its own.
   */
  let placesHeld:
    | { bodies: object; analyticBodies: object; key: number }
    | undefined;
  let nextPlaces = 1;
  const withPlacesHeld = (
    input: PredictionInput,
  ): { input: PredictionInput; places?: number } => {
    const ephemeris = input.system?.ephemeris;
    if (!input.system || !ephemeris) return { input };
    const { bodies, analyticBodies } = ephemeris;
    if (
      placesHeld?.bodies !== bodies ||
      placesHeld.analyticBodies !== analyticBodies
    ) {
      placesHeld = { bodies, analyticBodies, key: nextPlaces++ };
      worker.postMessage({
        type: "places",
        key: placesHeld.key,
        bodies: placesToSend(bodies),
        analyticBodies: placesToSend(analyticBodies),
      });
    }
    return {
      input: {
        ...input,
        system: {
          ...input.system,
          ephemeris: { ...ephemeris, bodies: {}, analyticBodies: {} },
        },
      },
      places: placesHeld.key,
    };
  };
  const hold = (request: PredictionRequest | FramedRequest) => {
    const { sharedAs } = request;
    if (!sharedAs) return undefined;
    if (held?.sharedAs === sharedAs) return held.key;
    held = { sharedAs, key: nextHeld++ };
    worker.postMessage({
      type: "hold",
      held: held.key,
      ...withPlacesHeld(request.input),
      aero: request.aero,
      pilot: request.pilot,
      pilotSettings: request.pilotSettings,
      ...(request.waitEnds?.length ? { waitEnds: request.waitEnds } : {}),
      ...(request.flightSources?.length
        ? { flightSources: request.flightSources }
        : {}),
      ...("frames" in request ? { frames: request.frames } : {}),
    });
    return held.key;
  };

  const cancel = () => {
    if (!current) return;
    /* A run asked for in full flies on after its prediction has been answered, and holds what any other run holds. */
    const flying =
      current.settle !== undefined ||
      [...current.fulls.values()].some((full) => !full.answered);
    if (flying) {
      if (current.relay) closing.set(current.id, current.relay);
      worker.postMessage({ type: "cancel", id: current.id });
    }
    drop();
  };

  const predict = (
    request: PredictionRequest | FramedRequest,
  ): Promise<Prediction<AnyRun> | undefined> => {
    const {
      input,
      aero,
      pilot,
      pilotSettings,
      relay,
      relayKey: _relayKey,
      waitEnds,
      flightSources,
      paths,
      batches,
      maxTime,
      coastTurn,
      runs,
      onProgress,
      onFlown,
      onPartial,
      asRunsEnd,
      atOnce,
      askAfter,
      onTrack,
      sharedAs: _sharedAs,
      ...rest
    } = request;
    cancel();
    const id = nextId++;
    const heldAs = hold(request);
    return new Promise((resolve, reject) => {
      current = {
        id,
        settle: { resolve, reject },
        onProgress,
        onFlown,
        onPartial: onPartial as (prediction: Prediction<AnyRun>) => void,
        asRunsEnd,
        onTrack,
        relay,
        paths,
        withdrawn: new AbortController(),
        latest: undefined,
        fulls: new Map(),
      };
      const asked = {
        id,
        ...(relay ? { relayed: true } : {}),
        ...(paths ? { pathed: true, orbitsBy: orbitsBy() } : {}),
        ...(batches === undefined ? {} : { batches }),
        ...(maxTime === undefined ? {} : { maxTime }),
        ...(coastTurn === undefined ? {} : { coastTurn }),
        ...(runs === undefined ? {} : { runs }),
        ...(asRunsEnd ? { asRunsEnd } : {}),
        ...(atOnce === undefined ? {} : { atOnce }),
        ...(askAfter === undefined ? {} : { askAfter }),
        ...(onTrack ? { tracked: true } : {}),
      };
      if (heldAs !== undefined) {
        worker.postMessage({ type: "predict-held", held: heldAs, ...asked });
        return;
      }
      worker.postMessage({
        type: "predict",
        ...asked,
        ...withPlacesHeld(input),
        aero,
        pilot,
        pilotSettings,
        ...(waitEnds?.length ? { waitEnds } : {}),
        ...(flightSources?.length ? { flightSources } : {}),
        ...("frames" in rest ? { frames: rest.frames } : {}),
      });
    });
  };

  return {
    predict: predict as PredictionClient["predict"],
    hold(request) {
      hold(request);
    },
    full(run) {
      if (!current) return Promise.resolve(undefined);
      const asked = current.fulls.get(run);
      if (asked) return asked.promise;
      let resolve: (run: AnyRun | undefined) => void = () => {};
      const promise = new Promise<AnyRun | undefined>((r) => {
        resolve = r;
      });
      current.fulls.set(run, { promise, resolve });
      worker.postMessage({ type: "full", id: current.id, run });
      return promise;
    },
    balance(request) {
      const id = nextId++;
      return new Promise((resolve) => {
        balances.set(id, resolve);
        worker.postMessage({ type: "balance", id, ...request });
      });
    },
    cancel,
    dispose() {
      cancel();
      for (const answer of balances.values()) answer(undefined);
      balances.clear();
      disposed = true;
      /* A prediction cancelled in flight is given the time to close its runs, and no longer than that. */
      if (closing.size === 0) worker.terminate();
      else setTimeout(() => worker.terminate(), CLOSING_MILLISECONDS);
    },
  };
}
