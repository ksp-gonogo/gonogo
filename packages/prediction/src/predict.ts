import { chutesOf, resolveAero } from "./aero/resolve";
import { dragsOnly } from "./aero/stock";
import { modelsLinked } from "./bounded";
import { bytesAsDigest } from "./bytesDigest";
import {
  drawRuns,
  ERROR_SOURCES,
  RUNWAY_SOURCES,
  seedOf,
  ULLAGE_SOURCE,
} from "./errorSources";
import { batchedPaths, type CoastSource } from "./flightPaths";
import { modelGaps, settlesPropellant } from "./models";
import {
  ACTION_GROUP_KIND,
  withActionGroupSteps,
} from "./pilot/actionGroupSteps";
import { withDeviceSteps } from "./pilot/deviceSteps";
import { handOver } from "./pilot/handOver";
import { holdPilot } from "./pilot/holdPilot";
import { withInstantSteps } from "./pilot/instantSteps";
import { planPilot, type WaitEndRule } from "./pilot/planPilot";
import { withStageSteps } from "./pilot/stageSteps";
import type { AeroModel, Pilot, PilotLink } from "./providers";
import { keepTurns } from "./resourceTurns";
import { flownDrawnRuns, judgedRuns } from "./runsFlown";
import { settleGaps } from "./settle";
import { type FlightSourceRule, simulate } from "./simulate";
import type {
  ModelGap,
  Prediction,
  PredictionInput,
  PredictionRun,
  RunStep,
  StepFeasibility,
  TrackPoint,
} from "./types";

/** How many drawn runs a prediction flies between two publishes. */
export const RUNS_PER_BATCH = 8;
/** How many batches of drawn runs a prediction flies after its main run. */
export const BATCHES = 12;

/** A flown run with its resource series kept to its turns, the entries where some rate changes. */
const turned = (run: PredictionRun): PredictionRun =>
  run.resources ? { ...run, resources: keepTurns(run.resources) } : run;

/** Most points a drawn run's track keeps, so a flight that coasts for days hands the screen a line of bounded length for each run it draws. */
export const DRAWN_TRACK_POINTS = 4_000;

/**
 * A drawn run's track of more than `most` points, cut to points evenly in
 * time: its first and last point, and the points either side of every change
 * of body, are always kept. A track of `most` points or fewer is handed back
 * as it is.
 */
export function cutTrack(
  track: readonly TrackPoint[],
  most = DRAWN_TRACK_POINTS,
): readonly TrackPoint[] {
  if (track.length <= most) return track;
  const first = track[0];
  const last = track[track.length - 1];
  const every = (last.t - first.t) / (most - 2);
  const kept: TrackPoint[] = [first];
  let at = first.t;
  for (let i = 1; i < track.length - 1; i++) {
    const p = track[i];
    const crossing =
      p.body !== track[i - 1].body || p.body !== track[i + 1].body;
    if (crossing || p.t - at >= every) {
      kept.push(p);
      at = p.t;
    }
  }
  kept.push(last);
  return kept;
}

export interface PredictOptions {
  /** The aero model for a craft the game flies with a mod's aerodynamics, flown when its id is the craft's `aerodynamics`. Stock flies a `"stock"` craft without it. */
  aero?: AeroModel;
  /** What the aero model's registration built for this craft, handed to `aero.configure`. */
  aeroData?: unknown;
  /**
   * A pilot that flies the steps it covers, from the start of the plan, before
   * core's own pilot flies the rest from the craft in flight. Absent flies the
   * whole plan with core's own pilot.
   */
  pilot?: Pilot;
  /** What `pilot`'s registration built from the Topics it reads, handed to each run it begins. */
  pilotSettings?: unknown;
  /** The end rules of the wait steps an Uplink adds, which core's own pilot asks while the craft coasts through such a step. */
  waitEnds?: readonly WaitEndRule[];
  /** The flight sources Uplinks add, asked at every step of every run. */
  flightSources?: readonly FlightSourceRule[];
  /**
   * The way to the page for a pilot whose registration has a relay. Given
   * one, the runs of each batch fly together, so the pilot's requests overlap.
   */
  link?: PilotLink;
  /** The propagation provider, asked at each coast and burn in vacuum. With none, a run ends at the first of them. */
  paths?: CoastSource;
  /** How many batches of drawn runs to fly after the main run. Absent flies {@link BATCHES}. */
  batches?: number;
  /**
   * How many drawn runs fly together where there is a link or a provider to
   * wait on. Absent flies {@link RUNS_PER_BATCH}. Each run is the same flight
   * however many fly beside it.
   */
  atOnce?: number;
  /**
   * How many of the runs that fly together are started before their first
   * asks are sent to the provider. The rest are then started one at a time
   * while a request is with the provider, so the first runs end early and the
   * thread is never left waiting. Absent starts every one of them first, which
   * costs the fewest requests.
   */
  askAfter?: number;
  /** Seconds of flight after which a run that has not ended otherwise stops as still flying. Absent leaves it to the plan. */
  maxTime?: number;
  /** Radians of true anomaly between two samples of a coast that keeps to its conic, in place of the spacing by height. Absent spaces every coast by height. */
  coastTurn?: number;
  /** Called as each run finishes, with how many are done of how many. */
  onProgress?: (done: number, of: number) => void;
  /**
   * Called as each run flies, with the run's number and its seconds of flight
   * so far, and once more with `ended` true when it has finished. A run that
   * goes back over a stretch reports those seconds again. `track` is the
   * run's track to that moment where it has one to give. It goes on growing,
   * so a caller that keeps it takes a copy.
   */
  onFlown?: (
    run: number,
    seconds: number,
    ended: boolean,
    track?: readonly TrackPoint[],
  ) => void;
  /** Called with the prediction so far: after the main run, then after each batch, or after each run with `asRunsEnd`. The last call carries the finished prediction. */
  onPartial?: (prediction: Prediction) => void;
  /** True hands the prediction on as each run ends, with the runs in the order of their numbers. */
  asRunsEnd?: boolean;
  /** Checked between runs: a prediction that is no longer wanted stops and answers `undefined`. */
  cancelled?: () => boolean;
  /**
   * The runs to fly, by their own numbers, in place of every run: 0 is the
   * main run and a number above it a drawn run. Each is the run the whole
   * prediction flies at that number, so the runs of one prediction can be
   * shared among workers and put back together in order. Absent flies them
   * all.
   */
  runs?: readonly number[];
}

/* Lets a waiting message in between two runs, which is how a cancel reaches a prediction that is flying. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/* The longest the runs flying together compute, in milliseconds, before a waiting message is let in. */
const TURN_MS = 16;

/*
 * A way to let a waiting message in that costs no timer's least wait, which a
 * browser adds to every timer set from a timer. Made on first use, and closed
 * so the port holds no thread open.
 */
function messageTurns(): { turn: () => Promise<void>; close: () => void } {
  let channel: MessageChannel | undefined;
  const waiting: Array<() => void> = [];
  return {
    turn: () => {
      if (typeof MessageChannel === "undefined") return breathe();
      if (!channel) {
        channel = new MessageChannel();
        channel.port1.onmessage = () => waiting.shift()?.();
      }
      const { port2 } = channel;
      return new Promise<void>((resolve) => {
        waiting.push(resolve);
        port2.postMessage(0);
      });
    },
    close: () => {
      channel?.port1.close();
      channel?.port2.close();
      channel = undefined;
    },
  };
}

/**
 * What flies several runs on one thread: each run computes alone until it asks
 * the provider or ends, then the next one waiting goes on, with a waiting
 * message let in every {@link TURN_MS}. The asks the runs make are held and
 * sent as one request when `idle` says so, which is called each time every run
 * is waiting.
 */
function runsTogether() {
  const turns: Array<() => void> = [];
  const held: Array<() => void> = [];
  const messages = messageTurns();
  let out = 0;
  let computing = false;
  let stops = 0;
  let letting = false;
  let last = performance.now();
  let looking = false;
  let closed = false;
  let idle: (() => void) | undefined;

  /* Looks again once the thread is free, which is when every run is waiting on something. */
  const look = () => {
    if (looking || closed) return;
    looking = true;
    void messages.turn().then(() => {
      looking = false;
      if (letting || closed) return;
      /* A run that is neither computing nor asking is waiting on something else, and no longer holds the others. */
      computing = false;
      if (turns.length > 0) next();
      else idle?.();
    });
  };
  /* Sends every request held, and looks again once they are out, since the thread is then free for another run. */
  const send = () => {
    if (held.length === 0) return;
    for (const sent of held.splice(0)) sent();
    look();
  };
  const go = () => {
    computing = true;
    turns.shift()?.();
    /* A run given its turn may be waiting on something else still, so the others are looked at again once the thread is free. */
    look();
  };
  const next = () => {
    if (computing || letting) return;
    if (turns.length === 0) return look();
    if (performance.now() - last < TURN_MS) return go();
    letting = true;
    void messages.turn().then(() => {
      letting = false;
      last = performance.now();
      if (turns.length > 0) go();
      else look();
    });
  };
  /* Told as a run stops computing. */
  const stopped = () => {
    stops += 1;
    computing = false;
    next();
  };
  /* Resolves when it is the caller's turn to compute. */
  const turn = () =>
    new Promise<void>((resolve) => {
      turns.push(resolve);
      next();
    });

  return {
    turn,
    stopped,
    /** Runs `begin`, which computes until its run first waits on anything, and lets the next run go on then. */
    begun: <T>(begin: () => T): T => {
      const before = stops;
      const begun = begin();
      if (stops === before) stopped();
      return begun;
    },
    /** How many requests are with the provider. */
    out: () => out,
    /** How many requests hold asks not yet sent. */
    held: () => held.length,
    /** Sends every request held. */
    send,
    whenIdle: (then: (() => void) | undefined) => {
      idle = then;
      if (then) look();
    },
    paths: (source: CoastSource): CoastSource => {
      const joined = batchedPaths(
        {
          paths: async (asks) => {
            out += 1;
            try {
              return await source.paths(asks);
            } finally {
              out -= 1;
              look();
            }
          },
        },
        () =>
          new Promise<void>((sent) => {
            held.push(sent);
            look();
          }),
      );
      return {
        paths: async (asks) => {
          stopped();
          const answers = await joined.paths(asks);
          await turn();
          return answers;
        },
      };
    },
    close: () => {
      closed = true;
      messages.close();
    },
  };
}

const draw = (draws: Readonly<Record<string, number>>, id: string) =>
  draws[id] ?? 0;

/**
 * The text a prediction's runs are seeded from: its craft, its body and its
 * plan, with whatever else of its input holds from one game session to the
 * next. Left out are the ground, the launch site's surveyed place, the air's
 * table, the game time, the models, the provider's places and the game's
 * numbering of the bodies, so the runs draw the same values whatever those
 * hold. A byte array is written as its digest.
 */
export function seedText(input: PredictionInput): string {
  /*
   * The game reads a launch site's place off its scene each time the scene
   * loads and works the air's temperatures out from where the sun stands at
   * that moment, and a model carries what its provider answered then. None of
   * them comes back the same to the last digit in another game session.
   */
  return JSON.stringify(
    {
      ...input,
      ground: undefined,
      launch: undefined,
      models: undefined,
      body: { ...input.body, atmosphere: undefined },
      system: input.system && {
        ...input.system,
        ut: undefined,
        ephemeris: undefined,
        bodies: input.system.bodies.map(
          ({ index: _index, atmosphere: _atmosphere, ...body }) => body,
        ),
      },
    },
    (_k, value) => bytesAsDigest(value),
  );
}

/**
 * Whether a run began at rest on the pad and ended there without the craft
 * rising off it or any engine making thrust. A craft whose engine burned and
 * could not lift it is not one: a drawn run's thrust may.
 */
function neverLeftThePad(input: PredictionInput, run: PredictionRun): boolean {
  if (input.launch.runway) return false;
  if (input.start !== undefined && input.start.resting !== true) return false;
  if (run.outcome.kind !== "flying" && run.outcome.kind !== "resting")
    return false;
  if (run.samples.length === 0) return false;
  if (run.samples.some((s) => s.propulsion.currentThrust > 0)) return false;
  const from = run.track[0]?.altitude;
  return from !== undefined && run.apex.altitude - from < PAD_RISE;
}

/** Metres a craft rises before it has left the pad. */
const PAD_RISE = 1;

/** The aero model, the pilot and the draws of a prediction, with the way to fly any one of its runs. */
function flights(
  input: PredictionInput,
  options: PredictOptions,
  joinPaths: (source: CoastSource) => CoastSource = batchedPaths,
) {
  const aero = resolveAero(input.craft.aerodynamics, options.aero);
  if (!aero)
    throw new Error(
      `no aero model flies a craft the game flies with "${input.craft.aerodynamics}" aerodynamics`,
    );
  const { aeroData } = options;
  const chutes = chutesOf(aero, aeroData);
  const waitKinds = new Set(
    (options.waitEnds ?? []).flatMap((r) => [...r.steps]),
  );
  const held = input.start?.hold;
  /* A craft's held controls with no plan are flown as they stand, by a pilot that decides nothing. */
  const core =
    held && input.plan.steps.length === 0
      ? holdPilot(held, input.start?.throttle ?? 0)
      : withDeviceSteps(
          withActionGroupSteps(
            withStageSteps(
              withInstantSteps(
                planPilot(input.body, input.system, options.waitEnds),
              ),
            ),
          ),
        );
  /* A plan with no steps has nothing to hand over, so a given pilot flies the whole flight. */
  const pilot = !options.pilot
    ? core
    : input.plan.steps.length === 0
      ? options.pilot
      : handOver(options.pilot, core);
  const { pilotSettings, link, flightSources } = options;
  const paths = options.paths && joinPaths(options.paths);
  const sources = ERROR_SOURCES.filter(
    (s) => s.applies === "every-run" || pilot.flownByHand,
  );
  const settling = settlesPropellant(input.models ?? []);
  const { ground } = input;
  const seed = seedOf(seedText(input));
  const batches = options.batches ?? BATCHES;
  const drawn = drawRuns(sources, seed, batches, RUNS_PER_BATCH);
  /* Drawn from a sequence of its own, so the other sources draw the same values with it as without it. */
  if (settling) {
    const ullage = drawRuns(
      [ULLAGE_SOURCE],
      seedOf(`${seed}:ullage`),
      batches,
      RUNS_PER_BATCH,
    );
    for (const [i, d] of ullage.entries()) Object.assign(drawn[i], d);
  }
  /* Drawn from a sequence of its own too, for the same reason. */
  if (input.launch.runway) {
    const runway = RUNWAY_SOURCES.filter(
      (s) => s.applies === "every-run" || pilot.flownByHand,
    );
    const rolled = drawRuns(
      runway,
      seedOf(`${seed}:runway`),
      batches,
      RUNS_PER_BATCH,
    );
    for (const [i, d] of rolled.entries()) Object.assign(drawn[i], d);
  }
  /* Run 0 is the main run, with nothing drawn. Run n after it flies the draws at n - 1. */
  const fly = async (
    run: number,
    record: "full" | "track",
    onFlown?: (seconds: number, track?: readonly TrackPoint[]) => void,
  ): Promise<PredictionRun> => {
    if (run === 0)
      return turned(
        await simulate(input, {
          aero,
          aeroData,
          chutes,
          pilot,
          pilotSettings,
          link,
          cancelled: options.cancelled,
          waitKinds,
          flightSources,
          record,
          ground: ground?.[0],
          paths,
          maxTime: options.maxTime,
          coastTurn: options.coastTurn,
          onFlown,
        }),
      );
    const draws = drawn[run - 1];
    const flown = await simulate(input, {
      aero,
      aeroData,
      chutes,
      pilot,
      pilotSettings,
      link,
      cancelled: options.cancelled,
      waitKinds,
      flightSources,
      record,
      paths,
      maxTime: options.maxTime,
      coastTurn: options.coastTurn,
      onFlown,
      conditions: {
        aero: draws.aero,
        rolling: draws.rolling,
        thrust: draws.thrust,
      },
      ullage: draws.ullage,
      ground: ground?.[run],
      hand: pilot.flownByHand
        ? {
            pitchError: draw(draws, "pitch"),
            headingError: draw(draws, "heading"),
            throttleDelay: draw(draws, "throttle-timing"),
            stageDelay: 0,
            rotationError: draw(draws, "rotation-speed"),
          }
        : undefined,
    });
    return {
      ...turned(flown),
      ...(record === "track" ? { track: cutTrack(flown.track) } : {}),
      run,
      weight: 1,
      draws,
    };
  };
  return { aero, aeroData, pilot, planned: 1 + drawn.length, fly };
}

/**
 * Predicts the craft's flight through the plan. The main run flies first,
 * with every error source at its nominal value. Batches of
 * {@link RUNS_PER_BATCH} drawn runs follow, each run with its own value of
 * every source in {@link ERROR_SOURCES} that applies, and each from the pad
 * with a fresh pilot.
 *
 * The draws come from the sources' own distributions, so every drawn run is
 * as likely as every other and carries the weight 1. The same craft, body
 * and plan always give the same draws in the same order, in any game session.
 *
 * The main run carries full samples and the drawn runs their tracks alone.
 * {@link flyRun} flies any one of them again with its samples.
 *
 * The craft's `aerodynamics` picks the aero model: stock for `"stock"`, the
 * given model when its id matches, and otherwise no model, which throws,
 * because the stock model must not stand in for another's air.
 */
export async function predict(
  input: PredictionInput,
  options: PredictOptions = {},
): Promise<Prediction | undefined> {
  const together = runsTogether();
  try {
    return await predicted(input, options, together);
  } finally {
    together.close();
  }
}

async function predicted(
  input: PredictionInput,
  options: PredictOptions,
  sharing: ReturnType<typeof runsTogether>,
): Promise<Prediction | undefined> {
  const flight = flights(input, options, sharing.paths);
  const { aero, aeroData, pilot, fly } = flight;
  let { planned } = flight;

  const gaps: ModelGap[] = [];
  const stock = aero.id === "stock";
  if (
    stock &&
    input.craft.parts.some((p) => {
      const surface = p.liftingSurface;
      return surface?.controlRange ? !dragsOnly(surface) : false;
    })
  )
    gaps.push("control-surfaces");
  if (
    input.craft.parts.some((p) => p.parachute || p.canopies?.length) ||
    (aero.parachutes?.(aeroData).length ?? 0) > 0
  )
    gaps.push("parachute-safety");
  if (input.launch.runway) gaps.push("ground-handling");
  if (
    input.craft.parts.some((p) =>
      [p.engine, p.otherMode].some((mode) =>
        mode?.propellants.some((x) => x.name === "IntakeAir"),
      ),
    )
  )
    gaps.push("intake-air");
  if (input.plan.steps.some((s) => s.kind === ACTION_GROUP_KIND))
    gaps.push("action-groups");
  if (stock && input.craft.parts.some((p) => !p.dragCube && !p.liftingSurface))
    gaps.push("parts-without-drag");
  if (input.craft.parts.some((p) => p.thermal)) gaps.push("heating");

  const runs: PredictionRun[] = [];
  const soFar = (): Prediction => ({
    runs: [...runs],
    centre: 0,
    planned,
    aeroModel: aero.id,
    pilot: pilot.id,
    feasibility: feasibilityOf(input, runs),
    gaps,
    modelGaps: [
      ...modelGaps(
        input.linkRate === undefined
          ? (input.models ?? [])
          : modelsLinked(input.models),
      ),
      ...settleGaps(input.craft.parts, input.plan.steps),
    ],
    aeroGaps: aero.gaps?.(input.craft.parts, aeroData) ?? [],
  });

  /* The answer is the last prediction handed to `onPartial`, the same object. */
  let latest = soFar();
  /* With a link or a provider to wait on, the runs of a batch fly together, so their requests share a tick; otherwise one after another. */
  const together =
    options.link || options.paths
      ? Math.max(1, Math.floor(options.atOnce ?? RUNS_PER_BATCH))
      : 1;
  const order =
    options.runs?.filter((n) => Number.isInteger(n) && n >= 0 && n < planned) ??
    Array.from({ length: planned }, (_, n) => n);
  for (let at = 0; at < order.length; ) {
    if (at > 0) await breathe();
    if (options.cancelled?.()) return undefined;
    const count = order[at] === 0 ? 1 : Math.min(together, order.length - at);
    const numbers = order.slice(at, at + count);
    let done = runs.length;
    const flying: Promise<PredictionRun>[] = [];
    let ended = 0;
    let allEnded: (() => void) | undefined;
    const start = () => {
      const n = numbers[flying.length];
      let seconds = 0;
      const flown =
        options.onFlown &&
        ((s: number, track?: readonly TrackPoint[]) => {
          seconds = Math.max(seconds, s);
          options.onFlown?.(n, seconds, false, track);
        });
      const flight = sharing
        .turn()
        .then(() =>
          sharing.begun(() => fly(n, n === 0 ? "full" : "track", flown)),
        )
        .then((r) => {
          options.onFlown?.(n, seconds, true);
          options.onProgress?.(++done, planned);
          if (options.asRunsEnd) {
            const after = runs.findIndex((x) => (x.run ?? 0) > n);
            runs.splice(after < 0 ? runs.length : after, 0, r);
            latest = soFar();
            options.onPartial?.(latest);
          }
          return r;
        })
        .finally(() => {
          ended += 1;
          sharing.stopped();
          if (ended === flying.length) allEnded?.();
        });
      /* What a run threw is read once every run of the batch has ended. Until then nothing else handles it, and a worker reports it as an uncaught error. */
      flight.catch(() => {});
      flying.push(flight);
    };
    const first = Math.min(
      count,
      Math.max(1, Math.floor(options.askAfter ?? count)),
    );
    while (flying.length < first) start();
    /*
     * Every run is waiting. With a request at the provider the thread would
     * wait too, so another run starts. With none there, what the runs ask is
     * sent as one request, so the provider is sent a request for each time
     * the runs wait and not one for each run, and a run starts only where no
     * run asks anything.
     */
    sharing.whenIdle(() => {
      if (options.cancelled?.()) {
        sharing.send();
        if (ended === flying.length) allEnded?.();
        return;
      }
      if (
        flying.length < count &&
        (sharing.out() > 0 || sharing.held() === 0)
      ) {
        start();
        return;
      }
      if (sharing.out() === 0) sharing.send();
    });
    /* Every run started is waited for, the ones that threw too, so none is still closing when the batch is given up. */
    await new Promise<void>((resolve) => {
      allEnded = () => {
        if (flying.length === count || options.cancelled?.()) resolve();
      };
      if (ended === flying.length) allEnded();
    });
    sharing.whenIdle(undefined);
    const settled = await Promise.allSettled(flying);
    /* Given up, it has no answer, whether its runs ended or threw at the cancel, and whether or not the last of them had started. */
    if (flying.length < count || options.cancelled?.()) return undefined;
    const flown: PredictionRun[] = [];
    for (const run of settled) {
      if (run.status === "rejected") throw run.reason;
      flown.push(run.value);
    }
    if (!options.asRunsEnd) runs.push(...flown);
    /* A main run that never rose off the pad is flown the same by every draw, so none is flown. */
    const main = flown.find((r) => r.run === 0);
    if (main !== undefined && neverLeftThePad(input, main)) {
      planned = 1;
      latest = soFar();
      options.onPartial?.(latest);
      break;
    }
    /* The last batch is handed on whatever its run numbers, so a prediction of chosen runs ends with an answer. */
    if (
      !options.asRunsEnd &&
      (at + count >= order.length ||
        numbers.some((n) => n % RUNS_PER_BATCH === 0))
    ) {
      latest = soFar();
      options.onPartial?.(latest);
    }
    at += count;
  }
  return latest;
}

/**
 * Flies one run of the prediction {@link predict} makes for the same input
 * and options, with full samples: `run` 0 is the main run, and a number
 * above it the drawn run {@link predict} gives that number. The flight is
 * the one the prediction flew, to the same end at the same moment. Answers
 * `undefined` for a number the prediction has no run at.
 */
export async function flyRun(
  input: PredictionInput,
  run: number,
  options: Pick<
    PredictOptions,
    | "aero"
    | "aeroData"
    | "pilot"
    | "pilotSettings"
    | "link"
    | "paths"
    | "batches"
    | "flightSources"
    | "cancelled"
  > = {},
): Promise<PredictionRun | undefined> {
  const { planned, fly } = flights(input, options);
  if (!Number.isInteger(run) || run < 0 || run >= planned) return undefined;
  return fly(run, "full");
}

/**
 * How many runs met each step the model can fly. The drawn runs are counted
 * once any has flown, and the main run alone until then. A run a provider
 * refused before its last step is not counted.
 */
export function feasibilityOf(
  input: Pick<PredictionInput, "plan">,
  all: readonly Omit<PredictionRun, "samples">[],
): StepFeasibility[] {
  const runs = judgedRuns(all);
  const drawn = flownDrawnRuns(all).length > 0;
  const feasibility: StepFeasibility[] = [];
  for (const step of input.plan.steps) {
    const judged = runs.filter((r) =>
      r.steps.some((s) => s.stepId === step.id && s.covered),
    );
    if (judged.length === 0) continue;
    const spreadOf = (xs: number[]) => {
      xs.sort((a, b) => a - b);
      return xs.length > 0
        ? {
            median: (xs[(xs.length - 1) >> 1] + xs[xs.length >> 1]) / 2,
            min: xs[0],
            max: xs[xs.length - 1],
          }
        : undefined;
    };
    const spread = (pick: (s: RunStep) => number | undefined) =>
      spreadOf(
        judged
          .flatMap((r) =>
            r.steps
              .filter((s) => s.stepId === step.id && s.reachedAt !== undefined)
              .map(pick),
          )
          .filter((x): x is number => x !== undefined),
      );
    /*
     * A run's Δv left at the start of a step is what it had left after the
     * step plus what the step used, what went with the stages it dropped and what
     * its jets no longer breathing air took off the figure. A run that did not reach the step has no figure.
     */
    const dvLeftAtStart = spreadOf(
      judged.flatMap((r) => {
        const s = r.steps.find((x) => x.stepId === step.id);
        if (s?.reachedAt === undefined || s.dvLeft === undefined) return [];
        return (
          s.dvLeft + (s.dvUsed ?? 0) + (s.dvDropped ?? 0) + (s.dvSwitched ?? 0)
        );
      }),
    );
    const dvLeft = spread((s) => s.dvLeft);
    const dvUsed = spread((s) => s.dvUsed);
    const cut = judged.filter((r) => cutBefore(r, step.id)).length;
    feasibility.push({
      stepId: step.id,
      of: judged.length,
      met: judged.filter((r) =>
        r.steps.some((s) => s.stepId === step.id && s.reachedAt !== undefined),
      ).length,
      ...(cut > 0 ? { cut } : {}),
      ...(drawn ? { drawn: true as const } : {}),
      ...(judged.some((r) =>
        r.steps.some((s) => s.stepId === step.id && s.unknown),
      )
        ? { unknown: true as const }
        : {}),
      ...(dvLeft ? { dvLeft } : {}),
      ...(dvUsed ? { dvUsed } : {}),
      ...(dvLeftAtStart ? { dvLeftAtStart } : {}),
    });
  }

  return feasibility;
}

/** Whether a run was stopped at its time limit before it met a step it has given no reason for missing. */
function cutBefore(
  run: Omit<PredictionRun, "samples">,
  stepId: string,
): boolean {
  if (run.outcome.kind !== "flying" || !run.outcome.timeCapped) return false;
  if (run.error !== undefined) return false;
  if (run.steps.some((s) => s.stepId === stepId && s.reachedAt !== undefined))
    return false;
  return !run.events.some(
    (e) =>
      (e.kind === "note" || e.kind === "error") &&
      e.step === stepId &&
      !e.stalls,
  );
}
