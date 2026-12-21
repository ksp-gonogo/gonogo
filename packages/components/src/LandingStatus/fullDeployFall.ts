import type { Value } from "@ksp-gonogo/sitrep-sdk";

/** The two pairs of figures `vessel.landing` gives for the fall through air: on the drag measured now, and with the parachutes still to open counted. */
interface LandingFall {
  projectedTouchdownSpeed?: Value<"m/s"> | null;
  atmosphericTimeToImpact?: Value<"s"> | null;
  fullDeployTouchdownSpeed?: Value<"m/s"> | null;
  fullDeployTimeToImpact?: Value<"s"> | null;
}

/** The speed the craft touches down at through air: with its parachutes opened where any has still to open, else on the drag it has now. */
export function touchdownSpeedOf(
  landing: LandingFall | null | undefined,
): Value<"m/s"> | null {
  return (
    landing?.fullDeployTouchdownSpeed ??
    landing?.projectedTouchdownSpeed ??
    null
  );
}

/** Which of the two times to impact goes with {@link touchdownSpeedOf}. */
export function impactTimeField(
  landing: LandingFall | null | undefined,
): "fullDeployTimeToImpact" | "atmosphericTimeToImpact" {
  return landing?.fullDeployTimeToImpact != null
    ? "fullDeployTimeToImpact"
    : "atmosphericTimeToImpact";
}

/** The time to impact that goes with {@link touchdownSpeedOf}. */
export function impactTimeOf(
  landing: LandingFall | null | undefined,
): Value<"s"> | null {
  return landing?.[impactTimeField(landing)] ?? null;
}
