import { getViewUt, useViewUt } from "@ksp-gonogo/sitrep-client";
import { magnitudeOf } from "@ksp-gonogo/sitrep-sdk";

/* One conversion site for both readers, so the package's magnitude budget prices it once. */
function seconds(ut: ReturnType<typeof getViewUt>): number | undefined {
  return magnitudeOf(ut) ?? undefined;
}

/**
 * The view instant in plain UT seconds, or undefined with no clock mounted:
 * what a host service stores, sends to stations and settles against, such as an
 * alarm's fired time or the instant a maneuver trigger was armed.
 */
export function viewUtSeconds(): number | undefined {
  return seconds(getViewUt());
}

/**
 * The view instant in plain UT seconds, re-read every frame, or undefined with
 * no clock mounted. Used by the alarm banner so its countdown keeps time with
 * Warp Control.
 */
export function useViewUtSeconds(): number | undefined {
  return seconds(useViewUt());
}
