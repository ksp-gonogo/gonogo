import { stockAero } from "./aero/stock";
import {
  drawRuns,
  ERROR_SOURCES,
  RUNWAY_SOURCES,
  seedOf,
  ULLAGE_SOURCE,
} from "./errorSources";
import { modelGaps, modelsInForce } from "./models";
import {
  ACTION_GROUP_KIND,
  withActionGroupSteps,
} from "./pilot/actionGroupSteps";
import { handOver } from "./pilot/handOver";
import { withInstantSteps } from "./pilot/instantSteps";
import { planPilot, type WaitEndRule } from "./pilot/planPilot";
import type { AeroModel, Pilot, PilotLink } from "./providers";
import { simulate } from "./simulate";
import type {
  ModelGap,
  Prediction,
  PredictionInput,
  PredictionRun,
  StepFeasibility,
} from "./types";

/** How many drawn runs a prediction flies between two publishes. */
export const RUNS_PER_BATCH = 8;
/** How many batches of drawn runs a prediction flies after its main run. */
export const BATCHES = 12;

export interface PredictOptions {
  /** Aero models beyond the stock one, each for the `aerodynamics` id it registers under. */
  aeroModels?: readonly AeroModel[];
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
  /**
   * The way to the page for a pilot whose registration has a relay. Given
   * one, the runs of each batch fly together, so the pilot's requests overlap.
   */
  link?: PilotLink;
  /** How many batches of drawn runs to fly after the main run. Absent flies {@link BATCHES}. */
  batches?: number;
  /** Called as each run finishes, with how many are done of how many. */
  onProgress?: (done: number, of: number) => void;
  /** Called with the prediction so far: after the main run, then after each batch. The last call carries the finished prediction. */
  onPartial?: (prediction: Prediction) => void;
  /** Checked between runs: a prediction that is no longer wanted stops and answers `undefined`. */
  cancelled?: () => boolean;
}

/* Lets a waiting message in between two runs, which is how a cancel reaches a prediction that is flying. */
const breathe = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const draw = (draws: Readonly<Record<string, number>>, id: string) =>
  draws[id] ?? 0;

/** The aero model, the pilot and the draws of a prediction, with the way to fly any one of its runs. */
function flights(input: PredictionInput, options: PredictOptions) {
  const models = [stockAero, ...(options.aeroModels ?? [])];
  const aero =
    models.find((m) => m.id === input.craft.aerodynamics) ?? stockAero;
  const waitKinds = new Set(
    (options.waitEnds ?? []).flatMap((r) => [...r.steps]),
  );
  const core = withActionGroupSteps(
    withInstantSteps(planPilot(input.body, input.system, options.waitEnds)),
  );
  /* A plan with no steps has nothing to hand over, so a given pilot flies the whole flight. */
  const pilot = !options.pilot
    ? core
    : input.plan.steps.length === 0
      ? options.pilot
      : handOver(options.pilot, core);
  const { pilotSettings, link } = options;
  const sources = ERROR_SOURCES.filter(
    (s) => s.applies === "every-run" || pilot.flownByHand,
  );
  const settling = modelsInForce(input.models ?? []).some((m) =>
    (m.engines ?? []).some((e) => e.ullage),
  );
  const { ground } = input;
  /* The ground and the supplied coasts are left out of the seed, so the runs draw the same values with them as without them. */
  const seed = seedOf(
    JSON.stringify({
      ...input,
      ground: undefined,
      coasts: undefined,
      burnPaths: undefined,
    }),
  );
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
  ): Promise<PredictionRun> => {
    if (run === 0)
      return simulate(input, {
        aero,
        pilot,
        pilotSettings,
        link,
        waitKinds,
        record,
        ground: ground?.[0],
        burnPaths: input.burnPaths?.filter((b) => b.run === 0),
      });
    const draws = drawn[run - 1];
    const flown = await simulate(input, {
      aero,
      pilot,
      pilotSettings,
      link,
      waitKinds,
      record,
      burnPaths: input.burnPaths?.filter((b) => b.run === run),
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
    return { ...flown, run, weight: 1, draws };
  };
  return { aero, pilot, planned: 1 + drawn.length, fly };
}

/**
 * Predicts the craft's flight through the plan. The main run flies first,
 * with every error source at its nominal value. Batches of
 * {@link RUNS_PER_BATCH} drawn runs follow, each run with its own value of
 * every source in {@link ERROR_SOURCES} that applies, and each from the pad
 * with a fresh pilot.
 *
 * The draws come from the sources' own distributions, so every drawn run is
 * as likely as every other and carries the weight 1. The same craft, body,
 * launch site and plan always give the same draws in the same order.
 *
 * The main run carries full samples and the drawn runs their tracks alone.
 * {@link flyRun} flies any one of them again with its samples.
 *
 * The craft's `aerodynamics` picks the aero model. When no model is
 * registered for it, the stock model flies the runs and the prediction lists
 * the gap `"aerodynamics-differ"`.
 */
export async function predict(
  input: PredictionInput,
  options: PredictOptions = {},
): Promise<Prediction | undefined> {
  const { aero, pilot, planned, fly } = flights(input, options);

  const gaps: ModelGap[] = [];
  if (aero.id !== input.craft.aerodynamics) gaps.push("aerodynamics-differ");
  if (input.craft.parts.some((p) => p.liftingSurface?.controlRange))
    gaps.push("control-surfaces");
  if (input.craft.parts.some((p) => p.parachute)) gaps.push("parachute-safety");
  if (input.launch.runway) gaps.push("ground-handling");
  if (
    input.craft.parts.some((p) =>
      p.engine?.propellants.some((x) => x.name === "IntakeAir"),
    )
  )
    gaps.push("intake-air");
  if (input.plan.steps.some((s) => s.kind === ACTION_GROUP_KIND))
    gaps.push("action-groups");
  if (input.craft.parts.some((p) => !p.dragCube && !p.liftingSurface))
    gaps.push("parts-without-drag");

  const runs: PredictionRun[] = [];
  const soFar = (): Prediction => ({
    runs: [...runs],
    centre: 0,
    planned,
    aeroModel: aero.id,
    pilot: pilot.id,
    feasibility: feasibilityOf(input, runs),
    gaps,
    modelGaps: modelGaps(input.models ?? []),
  });

  /* The answer is the last prediction handed to `onPartial`, the same object. */
  let latest = soFar();
  /* With a link the runs of a batch fly together; without one, one after another. */
  const together = options.link ? RUNS_PER_BATCH : 1;
  for (let run = 0; run < planned; ) {
    if (run > 0) await breathe();
    if (options.cancelled?.()) return undefined;
    const count = run === 0 ? 1 : Math.min(together, planned - run);
    let done = runs.length;
    const flown = await Promise.all(
      Array.from({ length: count }, (_, i) =>
        fly(run + i, run + i === 0 ? "full" : "track").then((r) => {
          options.onProgress?.(++done, planned);
          return r;
        }),
      ),
    );
    runs.push(...flown);
    for (let n = run; n < run + count; n++) {
      if (n % RUNS_PER_BATCH !== 0) continue;
      latest = soFar();
      options.onPartial?.(latest);
    }
    run += count;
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
    "aeroModels" | "pilot" | "pilotSettings" | "link" | "batches"
  > = {},
): Promise<PredictionRun | undefined> {
  const { planned, fly } = flights(input, options);
  if (!Number.isInteger(run) || run < 0 || run >= planned) return undefined;
  return fly(run, "full");
}

/**
 * How many runs met each step the model can fly. The drawn runs are counted
 * once any has flown, and the main run alone until then.
 */
function feasibilityOf(
  input: PredictionInput,
  all: readonly PredictionRun[],
): StepFeasibility[] {
  const drawn = all.filter((r) => r.weight > 0);
  const runs = drawn.length > 0 ? drawn : all;
  const feasibility: StepFeasibility[] = [];
  for (const step of input.plan.steps) {
    const judged = runs.filter((r) =>
      r.steps.some((s) => s.stepId === step.id && s.covered),
    );
    if (judged.length === 0) continue;
    feasibility.push({
      stepId: step.id,
      of: judged.length,
      met: judged.filter((r) =>
        r.steps.some((s) => s.stepId === step.id && s.reachedAt !== undefined),
      ).length,
    });
  }

  return feasibility;
}
