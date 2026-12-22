import type { LaterStage, ThrustBuildUp } from "@ksp-gonogo/core";
import {
  dehydrateArgs,
  type EngineThrustBuildUp,
  type Value as Quantity,
} from "@ksp-gonogo/sitrep-sdk";
import { magnitudeOf } from "@ksp-gonogo/ui-kit";

type Quantityish<Unit extends string> =
  | Quantity<Unit>
  | number
  | null
  | undefined;

/** How long the operator takes to stage once a stage is empty, seconds. Too long only lights the burn early. */
export const STAGING_PAUSE_SECONDS = 2;

/** A stage row with the fields that say what it does when it takes over the burn. */
interface BurnableStage extends StageLike {
  stage: number;
  thrustActual: number;
  thrustVac: number;
  thrustBuildUp?: readonly EngineThrustBuildUp[];
}

/**
 * The wire's thrust build-up as the solve takes it, as a field to spread. An entry missing a figure is left out, and with none left the field is absent: how the thrust builds is then unknown, which the solve takes as full at once.
 */
function buildUpOf(
  entries: readonly EngineThrustBuildUp[] | null | undefined,
): { thrustBuildUp?: readonly ThrustBuildUp[] } {
  const known = dehydrateArgs(entries ?? []).filter(
    ({ thrustShare, response }) =>
      [thrustShare, ...Object.values(response ?? { missing: null })].every(
        (figure) => figure != null,
      ),
  );
  return known.length > 0 ? { thrustBuildUp: known } : {};
}

/** The four stage fields the rocket-equation solve needs, structural so tests can pass a literal; `NaN` for a field the wire did not carry. */
interface StageLike {
  deltaVActual: number;
  deltaVVac: number;
  startMass: number;
  endMass: number;
}

/**
 * Active-engine burn parameters for the suicide-burn solve: effective exhaust velocity `ve` (Isp * g0) and burnout mass.
 *
 * Prefers the active stage's `UNAGED_DELTA_V_BUDGET` row, since those engines fly the burn; the whole-vessel total averages engines of different Isp. Falls back to `dv.summary` plus `propulsion.dryMass` only without per-stage data (exact for a single-stage lander), and returns `{}` when nothing usable is on the wire.
 */
export function deriveActiveBurnParams(
  active: StageLike | null | undefined,
  propulsion:
    | { totalMass?: Quantityish<"t">; dryMass?: Quantityish<"t"> }
    | undefined,
  totalDvActual: number | undefined,
  totalDvVac: number | undefined,
): { exhaustVelocity?: number; burnoutMass?: number } {
  if (active) {
    const dv = Number.isFinite(active.deltaVActual)
      ? active.deltaVActual
      : active.deltaVVac;
    const { startMass, endMass } = active;
    if (
      Number.isFinite(dv) &&
      dv > 0 &&
      Number.isFinite(startMass) &&
      Number.isFinite(endMass) &&
      startMass > endMass &&
      endMass > 0
    ) {
      return {
        exhaustVelocity: dv / Math.log(startMass / endMass),
        burnoutMass: endMass,
      };
    }
  }
  const dv = totalDvActual ?? totalDvVac;
  const totalMass = magnitudeOf(propulsion?.totalMass);
  const dryMass = magnitudeOf(propulsion?.dryMass);
  if (
    dv != null &&
    Number.isFinite(dv) &&
    dv > 0 &&
    totalMass != null &&
    dryMass != null &&
    totalMass > dryMass &&
    dryMass > 0
  ) {
    return {
      exhaustVelocity: dv / Math.log(totalMass / dryMass),
      burnoutMass: dryMass,
    };
  }
  return {};
}

/** A stage row as the burn flies it, or null for one that makes no thrust or whose fuel is not known. */
function burnOf(
  row: BurnableStage,
): (Omit<LaterStage, "pause"> & { stage: number }) | null {
  const { exhaustVelocity, burnoutMass } = deriveActiveBurnParams(
    row,
    undefined,
    undefined,
    undefined,
  );
  const thrust = Number.isFinite(row.thrustActual)
    ? row.thrustActual
    : row.thrustVac;
  return exhaustVelocity !== undefined &&
    burnoutMass !== undefined &&
    thrust > 0
    ? {
        stage: row.stage,
        thrust,
        startMass: row.startMass,
        burnoutMass,
        exhaustVelocity,
        ...buildUpOf(row.thrustBuildUp),
      }
    : null;
}

/** The engine half of the burn solve's inputs. */
interface BurnInputs {
  availableThrust: number | undefined;
  totalMass: number | undefined;
  exhaustVelocity?: number;
  burnoutMass?: number;
  laterStages?: LaterStage[];
  ignitionDelay?: number;
  thrustBuildUp?: readonly ThrustBuildUp[];
  openNow?: number;
}

/**
 * The burn the whole craft can make, from its `dv.stages` rows: the stage burning now with the thrust and mass reported now, then each later one that makes thrust, with a pause for every staging between them.
 *
 * With every engine unlit (a reported thrust of zero) the burn starts at the next stage that has thrust. The first staging is the ignition itself, so only the ones after it delay the thrust.
 */
export function deriveBurnInputs({
  stages,
  activeStage,
  currentStage,
  availableThrust,
  throttleOpen,
  thrustBuildUp,
  totalMass,
  propulsion,
  totalDvActual,
  totalDvVac,
}: {
  stages: readonly BurnableStage[];
  activeStage: StageLike | null | undefined;
  currentStage: number | undefined;
  /** Thrust the lit engines can give, kN, and the craft's mass, tonnes, as reported now. */
  availableThrust: number | undefined;
  totalMass: number | undefined;
  /** The share of that thrust the lit engines give now, and how theirs builds, null or left out when that is not known. */
  throttleOpen?: Quantity<"ratio"> | undefined;
  thrustBuildUp?: readonly EngineThrustBuildUp[] | null | undefined;
  propulsion:
    | { totalMass?: Quantityish<"t">; dryMass?: Quantityish<"t"> }
    | undefined;
  totalDvActual: number | undefined;
  totalDvVac: number | undefined;
}): BurnInputs {
  const burns = stages
    .filter((row) => currentStage === undefined || row.stage <= currentStage)
    .map(burnOf)
    .filter((burn) => burn !== null)
    .sort((a, b) => b.stage - a.stage);
  const after = (from: number): LaterStage[] => {
    let before = from;
    return burns
      .filter((burn) => burn.stage < from)
      .map(({ stage, ...burn }) => {
        const pause = (before - stage) * STAGING_PAUSE_SECONDS;
        before = stage;
        return { ...burn, pause };
      });
  };

  if (availableThrust === 0 && burns.length > 0) {
    const [first] = burns;
    const stagings =
      currentStage === undefined ? 0 : currentStage - first.stage;
    return {
      availableThrust: first.thrust,
      totalMass: stagings === 0 ? totalMass : first.startMass,
      exhaustVelocity: first.exhaustVelocity,
      burnoutMass: first.burnoutMass,
      laterStages: after(first.stage),
      ignitionDelay: Math.max(0, stagings - 1) * STAGING_PAUSE_SECONDS,
      ...(first.thrustBuildUp ? { thrustBuildUp: first.thrustBuildUp } : {}),
    };
  }
  const litBuildUp = buildUpOf(thrustBuildUp);
  return {
    availableThrust,
    totalMass,
    ...litBuildUp,
    ...(litBuildUp.thrustBuildUp && throttleOpen
      ? dehydrateArgs({ openNow: throttleOpen })
      : {}),
    ...deriveActiveBurnParams(
      activeStage,
      propulsion,
      totalDvActual,
      totalDvVac,
    ),
    // Without the burning stage's own row the fallback already spends the whole craft's delta-v.
    laterStages:
      currentStage !== undefined &&
      burns.some((burn) => burn.stage === currentStage)
        ? after(currentStage)
        : [],
  };
}
