import type { PredictionGap } from "@ksp-gonogo/sitrep-sdk";
import { STANDARD_GRAVITY } from "@ksp-gonogo/sitrep-sdk/maths";
import { evaluate, makeCurve } from "./curve";
import { dot, normalize, rotate, type Vec3 } from "./math";
import type { CraftPart, PlanStep } from "./types";

/** The name the plan's settling step gives the craft's reaction-control thrusters. */
export const RCS_SOURCE = "RCS";

/** What a settling source gives a craft while it fires along an engine's axis. */
export interface SettleSource {
  /** The thrust along the axis, in kN. */
  thrust: number;
  /** The propellant mass it burns each second, in kg/s. */
  massFlow: number;
  /** The propellants it burns with their volume ratios. */
  propellants: readonly { name: string; ratio: number }[];
  /** The parts whose own propellant serves, for motors. Empty for RCS, which draws on the craft's tanks. */
  own: readonly string[];
  /** True for motors that cannot be throttled or shut down, which burn until their propellant is out. */
  locked: boolean;
}

/** What `settleSource` may be asked to leave out or limit. */
export interface SettleOptions {
  /** How many of the named part's engines are fired. Absent is every one that has propellant. */
  count?: number;
  /** True for an engine that still holds propellant. Absent counts every one. */
  fuelled?: (part: CraftPart) => boolean;
}

const vacuum = (isp: Parameters<typeof makeCurve>[0]) =>
  isp.length > 0 ? evaluate(makeCurve(isp), 0) : 0;

/** The nozzle directions of an RCS module with each repeated direction once. */
function distinct(directions: readonly Vec3[]): Vec3[] {
  const seen = new Set<string>();
  return directions.filter((d) => {
    const key = d.map((c) => c.toFixed(6)).join(",");
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * What `source` gives along `axis` (a unit vector in the craft's frame), from
 * the parts of `parts` that `onCraft` says are still aboard: every RCS thruster
 * for `"RCS"`, as the game fires them for a translation along the axis, or the
 * engines of the named part. `undefined` when none gives a thrust along the axis.
 *
 * A module gives its `thrusterPower` once for each way its nozzles push, not
 * for each entry in its list: the RV-105's list names every nozzle twice and the
 * game measured one `thrusterPower` a block along the axis (4 x 0.578 kN for
 * four blocks). A thruster asked for a share of its power fires that share, or
 * all of it from `fullThrustMin` when the module's `fullThrust` is set, as the
 * game's `ModuleRCS` does for a translation; the share is the cosine between
 * the thruster's push and the axis.
 */
export function settleSource(
  parts: readonly CraftPart[],
  onCraft: (partId: string) => boolean,
  source: string,
  axis: Vec3,
  options: SettleOptions = {},
): SettleSource | undefined {
  let thrust = 0;
  let massFlow = 0;
  let propellants: readonly { name: string; ratio: number }[] | undefined;
  const own: string[] = [];
  let locked = true;
  for (const part of parts) {
    if (!onCraft(part.id)) continue;
    if (source === RCS_SOURCE) {
      for (const module of part.rcs ?? []) {
        const isp = vacuum(module.isp);
        const power = module.thrusterPower * module.thrustLimiter;
        for (const direction of distinct(module.thrusterDirections)) {
          const along = dot(normalize(rotate(part.rotation, direction)), axis);
          if (!(along > 0)) continue;
          const share =
            module.fullThrust && along >= module.fullThrustMin ? 1 : along;
          thrust += power * share * along;
          if (isp > 0)
            massFlow += (power * share * 1000) / (isp * STANDARD_GRAVITY);
        }
        propellants ??= module.propellants;
      }
      continue;
    }
    if (part.title !== source || !part.engine) continue;
    if (options.count !== undefined && own.length >= options.count) continue;
    if (options.fuelled && !options.fuelled(part)) continue;
    const along = dot(
      normalize(rotate(part.rotation, part.engine.thrustDirection)),
      axis,
    );
    if (!(along > 0)) continue;
    const power = part.engine.maxThrust * part.engine.thrustLimiter;
    const isp = vacuum(part.engine.isp);
    thrust += power * along;
    if (isp > 0) massFlow += (power * 1000) / (isp * STANDARD_GRAVITY);
    propellants ??= part.engine.propellants;
    own.push(part.id);
    locked &&= part.engine.throttleLocked;
  }
  return thrust > 0 && propellants && propellants.length > 0
    ? { thrust, massFlow, propellants, own, locked: own.length > 0 && locked }
    : undefined;
}

/**
 * What the plan's settling steps leave out: a step that fires an odd number of
 * a part that stands on the craft as symmetric pairs pushes the stage off its
 * axis, which spins it and loses the light, and the prediction does not turn
 * the stage for it.
 */
export function settleGaps(
  parts: readonly CraftPart[],
  steps: readonly PlanStep[],
): PredictionGap[] {
  const out = new Map<string, PredictionGap>();
  for (const step of steps) {
    const { source, count } = step.inputs;
    if (step.kind !== "settle-propellant" || typeof source !== "string")
      continue;
    if (source === RCS_SOURCE || typeof count !== "number") continue;
    const aboard = parts.filter((p) => p.title === source && p.engine).length;
    if (aboard > 1 && aboard % 2 === 0 && Math.round(count) % 2 === 1)
      out.set(`settle-odd:${source}`, {
        id: `settle-odd:${source}`,
        label: `An odd number of ${source} spins the stage, which is not predicted`,
      });
  }
  return [...out.values()];
}
