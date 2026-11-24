import type {
  Prediction,
  PredictionRun,
  Takeoff,
  TakeoffPoint,
} from "@ksp-gonogo/prediction";
import { flownDrawnRuns, judgedRuns } from "@ksp-gonogo/prediction";

/** A curve the main run draws and the area the drawn runs cover about it, over one shared horizontal axis. */
export interface Band {
  /** The main run's curve, as far as the main run goes. */
  main: readonly { x: number; y: number }[];
  /** The lowest and highest value any drawn run has at each x, for the x that at least one run reaches. */
  low: readonly { x: number; y: number }[];
  high: readonly { x: number; y: number }[];
}

/** What planning mode can say of a prediction's take-off from a runway. */
export interface PlanningTakeoff {
  /** The main run's take-off. */
  main: Takeoff;
  /** How many of the drawn runs there are so far. */
  of: number;
  /**
   * Why the main run does not leave the ground: its nose does not come up, or
   * it runs out of runway before it has the speed to lift off. Absent when it
   * lifts off.
   */
  cause?: "nose" | "slow";
  /** How many drawn runs ended each way. */
  willNotRotate: number;
  tailStrike: number;
  offRunway: number;
  /** Speed through the air, in m/s, against metres along the runway's line. */
  speed: Band;
  /** Height above the runway, in metres, against metres along the runway's line. */
  height: Band;
}

/** Points on the shared horizontal axis of a {@link Band}. */
const STEPS = 60;

/** The profile's value of `pick` at `x` metres along, or `undefined` beyond where the run got to. */
function at(
  profile: readonly TakeoffPoint[],
  x: number,
  pick: (p: TakeoffPoint) => number,
): number | undefined {
  const last = profile.at(-1);
  if (!last || x > last.along) return undefined;
  const i = profile.findIndex((p) => p.along >= x);
  if (i <= 0) return pick(profile[0]);
  const a = profile[i - 1];
  const b = profile[i];
  const span = b.along - a.along;
  return span <= 0
    ? pick(b)
    : pick(a) + ((x - a.along) / span) * (pick(b) - pick(a));
}

function band(
  main: readonly TakeoffPoint[],
  drawn: readonly (readonly TakeoffPoint[])[],
  pick: (p: TakeoffPoint) => number,
): Band {
  const all = [main, ...drawn];
  const reach = Math.max(...all.map((p) => p.at(-1)?.along ?? 0));
  const grid = Array.from({ length: STEPS + 1 }, (_, i) => (reach * i) / STEPS);
  const curve = (profile: readonly TakeoffPoint[]) =>
    grid.flatMap((x) => {
      const y = at(profile, x, pick);
      return y === undefined ? [] : [{ x, y }];
    });
  const low: { x: number; y: number }[] = [];
  const high: { x: number; y: number }[] = [];
  for (const x of grid) {
    const ys = (drawn.length > 0 ? drawn : [main]).flatMap(
      (p) => at(p, x, pick) ?? [],
    );
    if (ys.length === 0) continue;
    low.push({ x, y: Math.min(...ys) });
    high.push({ x, y: Math.max(...ys) });
  }
  return { main: curve(main), low, high };
}

/**
 * How the craft's take-off went in the main run and across the drawn runs,
 * or `undefined` for a prediction of a craft that did not start on a runway.
 * Before any drawn run has flown the main run stands for all of them.
 */
export function summariseTakeoff(
  prediction: Pick<Prediction, "runs">,
): PlanningTakeoff | undefined {
  const main = prediction.runs.find((r) => r.weight === 0)?.takeoff;
  if (!main) return undefined;
  const drawn: PredictionRun[] = flownDrawnRuns(prediction.runs);
  const judged = judgedRuns(prediction.runs);
  const count = (pick: (r: PredictionRun) => boolean) =>
    judged.filter(pick).length;
  const profiles = drawn.map((r) => r.takeoff?.profile ?? []);
  const cause =
    main.liftOffAt !== undefined
      ? undefined
      : main.willNotRotate
        ? ("nose" as const)
        : ("slow" as const);
  return {
    main,
    of: judged.length,
    ...(cause ? { cause } : {}),
    willNotRotate: count((r) => r.takeoff?.willNotRotate === true),
    tailStrike: count((r) => r.takeoff?.tailStrike === true),
    offRunway: count((r) => r.outcome.kind === "off-runway"),
    speed: band(main.profile, profiles, (p) => p.speed),
    height: band(main.profile, profiles, (p) => p.height),
  };
}
