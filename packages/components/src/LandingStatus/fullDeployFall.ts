import { type Value, value } from "@ksp-gonogo/sitrep-sdk";

/** The three pairs of figures `vessel.landing` gives for the fall through air: on the drag measured now, with the parachutes still to open counted, and on the thrust of the engines while they burn. */
interface LandingFall {
  projectedTouchdownSpeed?: Value<"m/s"> | null;
  atmosphericTimeToImpact?: Value<"s"> | null;
  fullDeployTouchdownSpeed?: Value<"m/s"> | null;
  fullDeployTimeToImpact?: Value<"s"> | null;
  upwardThrustToWeight?: Value<"1"> | null;
  poweredTouchdownSpeed?: Value<"m/s"> | null;
  poweredTimeToImpact?: Value<"s"> | null;
  touchdownLimit?: Value<"m/s"> | null;
  touchdownLimitUnderParachutes?: Value<"m/s"> | null;
  parachuteDeployment?: string | null;
  touchdownSinkSpeed?: Value<"m/s"> | null;
  touchdownSinkLimit?: Value<"m/s"> | null;
}

/** Whether the craft is coming down on its engines, so the figures for a fall on drag alone do not describe it. */
export function isPowered(landing: LandingFall | null | undefined): boolean {
  return landing?.upwardThrustToWeight != null;
}

/** The speed the craft touches down at through air: on its thrust while its engines burn, null if that stops it above the ground; else the prediction run's, given in m/s; with no run, with its parachutes opened where any has still to open, else on the drag it has now. */
export function touchdownSpeedOf(
  landing: LandingFall | null | undefined,
  runSpeed?: number,
): Value<"m/s"> | null {
  if (isPowered(landing)) return landing?.poweredTouchdownSpeed ?? null;
  if (runSpeed !== undefined) return value("m/s", runSpeed);
  return (
    landing?.fullDeployTouchdownSpeed ??
    landing?.projectedTouchdownSpeed ??
    null
  );
}

/** Which of the three times to impact goes with {@link touchdownSpeedOf}. */
export function impactTimeField(
  landing: LandingFall | null | undefined,
):
  | "poweredTimeToImpact"
  | "fullDeployTimeToImpact"
  | "atmosphericTimeToImpact" {
  if (isPowered(landing)) return "poweredTimeToImpact";
  return landing?.fullDeployTimeToImpact != null
    ? "fullDeployTimeToImpact"
    : "atmosphericTimeToImpact";
}

/** The time to impact that goes with {@link touchdownSpeedOf}. */
export function impactTimeOf(
  landing: LandingFall | null | undefined,
): Value<"s"> | null {
  if (isPowered(landing)) return landing?.poweredTimeToImpact ?? null;
  return (
    landing?.fullDeployTimeToImpact ?? landing?.atmosphericTimeToImpact ?? null
  );
}

/** The speed the craft survives at touchdown: in the attitude it will hang in where it is expected to arrive under its parachutes, else in the one it has now. A canopy already out is expected to be, and one still armed only while no engine is flying the craft down. */
export function survivableSpeedOf(
  landing: LandingFall | null | undefined,
): Value<"m/s"> | null {
  const out =
    landing?.parachuteDeployment === "semi-deployed" ||
    landing?.parachuteDeployment === "deployed";
  const toOpen =
    !isPowered(landing) && landing?.fullDeployTouchdownSpeed != null;
  return (
    ((out || toOpen) && landing?.touchdownLimitUnderParachutes) ||
    (landing?.touchdownLimit ?? null)
  );
}

/** A speed the touchdown is judged by, and the one the craft survives. */
export interface JudgedTouchdown {
  speed: Value<"m/s"> | null;
  limit: Value<"m/s"> | null;
}

/** What a touchdown is judged by: the speed into the ground for a craft arriving on its wheels, which roll at any speed over it, else the whole speed. */
export function judgedTouchdown(
  landing: LandingFall | null | undefined,
  runSpeed?: number,
): JudgedTouchdown {
  if (landing?.touchdownSinkLimit != null) {
    return {
      speed: landing.touchdownSinkSpeed ?? null,
      limit: landing.touchdownSinkLimit,
    };
  }
  return {
    speed: touchdownSpeedOf(landing, runSpeed),
    limit: survivableSpeedOf(landing),
  };
}
