import {
  type BurnMoment,
  CORE_STEPS,
  type CurrentOrbit,
  circularizeAtApo,
  hohmannToRadius,
  type ManeuverPlan,
} from "@ksp-gonogo/core";
import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import {
  hohmannStart,
  meetsSurfaceBeforeBurn,
} from "../ManeuverPlanner/planning";
import { quantityOf, textOf } from "./inputs";
import type { PlanStep } from "./plan";
import type { PlanLive } from "./scoring";

/** The burn, in m/s, below which there is nothing to burn. */
const NOTHING_TO_BURN = 1;

/** How far either apsis of an orbit may lie from a Reach orbit step's altitude, as a fraction of it, for the step to be met. */
const TOLERANCE = 0.05;

/** One of the burns that take the craft to a Reach orbit step's orbit. */
export interface ReachBurn {
  prograde: Value<"m/s">;
  /** The point of the orbit the burn is made at. */
  moment: Extract<BurnMoment, "apoapsis" | "periapsis">;
  /** How long after the first burn this one is made. */
  after: Value<"s">;
}

/** Whether a closed orbit above the air is the one a Reach orbit step of altitude `target` asks for. */
export function orbitHeld(
  target: Value<"m">,
  periapsis: Value<"m">,
  apoapsis: Value<"m">,
  atmosphereTop: Value<"m"> | undefined,
): boolean {
  if (atmosphereTop !== undefined && periapsis.compare(atmosphereTop) <= 0)
    return false;
  return (
    periapsis.compare(target.times(1 - TOLERANCE)) >= 0 &&
    apoapsis.compare(target.times(1 + TOLERANCE)) <= 0
  );
}

/** The ids of the nodes a Reach orbit step has placed, in the order of its burns. */
export const nodesOf = (step: PlanStep): readonly string[] =>
  typeof step.inputs.nodes === "string" && step.inputs.nodes
    ? step.inputs.nodes.split(" ")
    : [];

/*
 * The Maneuver Planner's Hohmann to altitude from `orbit`, with the apsis each
 * of its two burns is made at.
 */
function transfer(
  orbit: CurrentOrbit,
  mu: number,
  target: number,
  start: "apo" | undefined,
): { plan: ManeuverPlan; moment: ReachBurn["moment"] }[] {
  const from = start ?? (target >= orbit.sma ? "peri" : "apo");
  const first = from === "apo" ? orbit.ApR : orbit.PeR;
  const moments = [
    from === "apo" ? "apoapsis" : "periapsis",
    target >= first ? "apoapsis" : "periapsis",
  ] as const;
  const sequence = hohmannToRadius(orbit, mu, value("ut", 0), target, from);
  return (sequence?.burns ?? []).map((plan, i) => ({
    plan,
    moment: moments[i],
  }));
}

/**
 * The burns that take the craft from the path it is on to the orbit each Reach
 * orbit step of `steps` asks for, by step id, as the Maneuver Planner's presets
 * plan them: the two burns of Hohmann to altitude, which starts at apoapsis from
 * a path whose lowest point is in the air. Where that apoapsis is already at the
 * step's altitude, the one burn that circularises there. A step has none while
 * the craft is on the ground, about another body, already in the orbit, or on a
 * path that does not get above the air or meets the ground before its apoapsis.
 */
export function reachBurns(
  steps: readonly PlanStep[],
  live: Pick<
    PlanLive,
    "body" | "landed" | "apoapsis" | "periapsis" | "atmosphereTop"
  >,
  orbit: {
    sma: number | undefined;
    ecc: number | undefined;
    mu: number | undefined;
    timeToAp: number | undefined;
    timeToPe: number | undefined;
  },
  radius: number | undefined,
): ReadonlyMap<string, readonly ReachBurn[]> {
  const found = new Map<string, readonly ReachBurn[]>();
  const { apoapsis, periapsis, atmosphereTop, body, landed } = live;
  const { sma, ecc, mu, timeToAp, timeToPe } = orbit;
  const air = atmosphereTop?.in("m").valueOf() ?? 0;
  if (
    landed !== false ||
    apoapsis === undefined ||
    periapsis === undefined ||
    radius === undefined ||
    sma === undefined ||
    ecc === undefined ||
    mu === undefined ||
    apoapsis.in("m").valueOf() <= air
  )
    return found;
  const current: CurrentOrbit = {
    sma,
    eccentricity: ecc,
    ApR: radius + apoapsis.in("m").valueOf(),
    PeR: radius + periapsis.in("m").valueOf(),
    timeToAp: value("s", 0),
    timeToPe: value("s", 0),
  };
  const clear = periapsis.in("m").valueOf() > air;
  if (
    !clear &&
    meetsSurfaceBeforeBurn({
      preset: "circularize-apo",
      mu,
      sma,
      ecc,
      PeR: current.PeR,
      bodyRadius: radius,
      timeToAp,
      timeToPe,
    })
  )
    return found;
  for (const step of steps) {
    if (step.kind !== CORE_STEPS.reachOrbit.id) continue;
    if (textOf(step, "body") !== body) continue;
    const target = quantityOf(step, "periapsis")?.in("m").valueOf();
    if (target === undefined || target <= air) continue;
    const altitude = value("m", target);
    if (orbitHeld(altitude, periapsis, apoapsis, atmosphereTop)) continue;
    const planned =
      !clear && orbitHeld(altitude, apoapsis, apoapsis, undefined)
        ? [
            {
              plan: circularizeAtApo(current, mu, value("ut", 0)),
              moment: "apoapsis" as const,
            },
          ]
        : transfer(
            current,
            mu,
            radius + target,
            hohmannStart(current, radius, air),
          );
    const made = planned.filter(
      (b) => Math.abs(b.plan.prograde) >= NOTHING_TO_BURN,
    );
    const [first] = made;
    if (!first) continue;
    found.set(
      step.id,
      made.map((b) => ({
        prograde: value("m/s", b.plan.prograde),
        moment: b.moment,
        after: b.plan.ut.minus(first.plan.ut),
      })),
    );
  }
  return found;
}

/**
 * A Reach orbit step as the prediction flies its `burns`: a burn step for each,
 * the last under the step's own id so the step's verdict is that of the orbit
 * it leaves. The nodes the step has in the game are named, the burns still to
 * make being the last of them.
 */
export function burnSteps(
  step: PlanStep,
  burns: readonly ReachBurn[],
): PlanStep[] {
  const nodes = nodesOf(step);
  /* The measured Δv and its mark are written from the run, so a run is not asked for again because of them. */
  const { needsDv: _, flown: _mark, ...bare } = step;
  return burns.map((burn, i) => {
    const node = nodes[nodes.length - burns.length + i];
    return {
      ...bare,
      id: i === burns.length - 1 ? step.id : `${step.id}~${i + 1}`,
      kind: "burn",
      inputs: {
        moment: burn.moment,
        /* Whole m/s, so the craft's path drifting by less does not ask for another run. */
        prograde: value("m/s", Math.round(burn.prograde.in("m/s").valueOf())),
        normal: value("m/s", 0),
        radial: value("m/s", 0),
        ...(node ? { node } : {}),
      },
    };
  });
}
