import { standingSituation } from "@ksp-gonogo/core";
import {
  buildElements,
  deriveCelestialFacts,
  getSystemBodies,
  getVesselIdentity,
  getVesselOrbit,
  getViewUt,
} from "@ksp-gonogo/sitrep-client";
import { isGroundedSituation } from "../LandingStatus/grounded";
import type { TransferContext } from "./transferPlan";

/**
 * What a transfer to `targetName` is planned from as the stream stands now, for
 * a caller that cannot use hooks, or null while any of it is missing and for a
 * craft on the ground.
 */
export function liveTransferContext(
  targetName: string,
  periapsisAltitude: number,
): TransferContext | null {
  const orbit = getVesselOrbit();
  const nowUt = getViewUt()?.valueOf();
  const identity = getVesselIdentity();
  if (!orbit || nowUt === undefined) return null;
  if (isGroundedSituation(standingSituation(identity))) return null;
  const craft = buildElements(orbit);
  if (!Object.values(craft).every(Number.isFinite)) return null;
  const { bodies } = deriveCelestialFacts(getSystemBodies()?.bodies);
  const craftBody = bodies.find((b) => b.index === orbit.referenceBodyIndex);
  const target = bodies.find((b) => b.name === targetName);
  if (!craftBody || !target) return null;
  return {
    vesselId: identity?.vesselId,
    craft,
    craftBody,
    target,
    bodies,
    periapsisAltitude,
    nowUt,
  };
}
