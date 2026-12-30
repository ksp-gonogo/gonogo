import { CORE_STEPS } from "@ksp-gonogo/core";
import {
  dynamicValue,
  hydrate,
  isValue,
  type PlanStepValue,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";

/** The size of a body, as far as the game has stated it. */
export interface BodyExtent {
  /** Metres from the body's centre to sea level. */
  radius: number | null;
  /** Metres from the body's centre to the edge of its sphere of influence. Null for the star, which has none. */
  soi: number | null;
}

/** The lowest and highest a quantity can be. A side with nothing to limit it is left out. */
interface Limits {
  min?: Value;
  max?: Value;
}

/*
 * The latest the game's clock can run to, in seconds, about 7.6 million
 * Kerbin years. The clock is a double, and past this its steps are longer than
 * the 0.02 s the game moves on by each physics frame.
 */
const LATEST_S = 2 ** 46;

/*
 * A take-off is flown at the kind's own default for a pitch or height that is
 * not above zero, so the least either can be is a small one that is flown as
 * it is written.
 */
const LEAST_TAKE_OFF = 0.1;

/* A heading or angle a full turn either way, so a negative one stands as it was typed. */
const FULL_TURN: Limits = { min: value("°", -360), max: value("°", 360) };

/** The highest a craft can be over `body` before it is another body's, above sea level. */
function ceilingOf(body: BodyExtent | undefined): Value | undefined {
  if (body?.soi == null || body.radius === null) return undefined;
  const height = value("m", body.soi - body.radius);
  return height.isFinite() && height.isPositive() ? height : undefined;
}

function limitsOf(
  kind: string,
  key: string,
  unit: string,
  body: BodyExtent | undefined,
): Limits {
  if (unit === "s" || unit === "ut")
    return { min: dynamicValue(unit, 0), max: dynamicValue(unit, LATEST_S) };
  switch (`${kind}.${key}`) {
    case `${CORE_STEPS.launch.id}.heading`:
    case `${CORE_STEPS.wait.id}.angle`:
      return FULL_TURN;
    case `${CORE_STEPS.takeOff.id}.pitch`:
      return { min: value("°", LEAST_TAKE_OFF), max: value("°", 90) };
    case `${CORE_STEPS.takeOff.id}.until`:
      return { min: value("m", LEAST_TAKE_OFF) };
    case `${CORE_STEPS.reachOrbit.id}.periapsis`:
      return { min: value("m", 0), max: ceilingOf(body) };
    /* An arrival below the surface is a planned impact, which goes no deeper than the body's centre. */
    case `${CORE_STEPS.transfer.id}.arrivalPeriapsis`:
      return {
        min: body?.radius == null ? undefined : value("m", -body.radius),
        max: ceilingOf(body),
      };
    default:
      return {};
  }
}

/**
 * `held` moved to the nearest value the game allows for the input `key` of a
 * step of `kind`, and `held` itself where it is allowed already. `body` is the
 * body the step names, whose size limits its heights; without it those are not
 * limited by size. A height that ends a launch or a wait has no limits, since
 * ground lies below sea level on some bodies, and neither has a Δv.
 */
export function quantityWithinLimits(
  kind: string,
  key: string,
  held: Value,
  body?: BodyExtent,
): Value {
  const { min, max } = limitsOf(kind, key, held.unit, body);
  if (min && held.lessThan(min)) return min.in(held.unit);
  if (max && held.greaterThan(max)) return max.in(held.unit);
  return held;
}

/** {@link quantityWithinLimits} for any input a step stores: a count is limited too, and a name is itself. */
export function withinLimits(
  kind: string,
  key: string,
  held: PlanStepValue,
  body?: BodyExtent,
): PlanStepValue {
  /* A settle burn is flown once for any count below 1. */
  if (typeof held === "number")
    return kind === CORE_STEPS.settle.id && key === "count"
      ? Math.max(1, held)
      : held;
  return isValue(held)
    ? quantityWithinLimits(kind, key, hydrate(held), body)
    : held;
}
