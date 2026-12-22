import type { Value } from "@ksp-gonogo/sitrep-sdk";

/** The three pairs of figures `vessel.landing` gives for the fall through air: on the drag measured now, with the parachutes still to open counted, and on the thrust of the engines while they burn. */
interface LandingFall {
  projectedTouchdownSpeed?: Value<"m/s"> | null;
  atmosphericTimeToImpact?: Value<"s"> | null;
  fullDeployTouchdownSpeed?: Value<"m/s"> | null;
  fullDeployTimeToImpact?: Value<"s"> | null;
  upwardThrustToWeight?: Value<"1"> | null;
  poweredTouchdownSpeed?: Value<"m/s"> | null;
  poweredTimeToImpact?: Value<"s"> | null;
}

/** Whether the craft is coming down on its engines, so the figures for a fall on drag alone do not describe it. */
export function isPowered(landing: LandingFall | null | undefined): boolean {
  return landing?.upwardThrustToWeight != null;
}

/** The speed the craft touches down at through air: on its thrust while its engines burn, null if that stops it above the ground; else with its parachutes opened where any has still to open, else on the drag it has now. */
export function touchdownSpeedOf(
  landing: LandingFall | null | undefined,
): Value<"m/s"> | null {
  if (isPowered(landing)) return landing?.poweredTouchdownSpeed ?? null;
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
