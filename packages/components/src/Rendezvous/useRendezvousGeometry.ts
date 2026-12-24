import { useTimelineKey } from "@ksp-gonogo/data";
import { useObservedVantage, useViewUt } from "@ksp-gonogo/sitrep-client";
import { TargetKind, type VesselTarget } from "@ksp-gonogo/sitrep-sdk";
import { useMemo } from "react";
import { bare } from "../shared/dockAngles";
import { heldByLoad, standingValue } from "../shared/standing";
import {
  type CraftGeometry,
  craftGeometry,
  craftOrbitFigure,
} from "./geometry/craft";
import {
  type EncounterGeometry,
  encounterGeometry,
  timeToPeriapsis,
} from "./geometry/encounter";
import { orbitalPeriod } from "./geometry/kepler";
import {
  approachOf,
  bodyNumbers,
  elementsOf,
  patchAround,
  patchNumbers,
} from "./geometry/telemetry";
import type { TargetClass } from "./levels";
import { useRendezvousPaths } from "./useRendezvousPaths";
import { rendezvousTopics } from "./useRendezvousReading";

/** Inside this range, in metres, a port target's own offset from the target's orbit-frame reading is what the circles draw; beyond it the two frames turn apart and the orbits give the figure. */
const PORT_FRAME_RANGE_M = 2000;

/** What the circles are drawn from, and the numbers the level choice reads, all from observed readings of now. */
export interface RendezvousGeometry {
  targetClass: TargetClass;
  craft: CraftGeometry | null;
  encounter: EncounterGeometry | null;
  /** The target body's name, for the readout. */
  bodyName: string | undefined;
  /** Whether the target body orbits a planet, so its disc is drawn as a moon. */
  bodyIsMoon: boolean;
  /** For a body: the range in radii of its sphere of influence. */
  rangeInSoi: number | undefined;
  /** For a body: the path already enters, or the craft is inside, its sphere of influence. */
  pathEntersBody: boolean;
  /** For a body: seconds to periapsis of the patch around it, and its altitude, metres. */
  periapsis: { inSeconds: number | null; altitude: number } | null;
  /** The elected propagation provider's own words when it would not give the two craft's paths. */
  pathRefusal: string | undefined;
}

const NONE: RendezvousGeometry = {
  targetClass: "craft",
  craft: null,
  encounter: null,
  bodyName: undefined,
  bodyIsMoon: false,
  rangeInSoi: undefined,
  pathEntersBody: false,
  periapsis: null,
  pathRefusal: undefined,
};

/** Seconds of path the circles need when no closest approach is reported and an orbit does not close. */
const OPEN_REACH_S = 900;

/**
 * Reads the craft's own orbit, the target's and the body table, and works the
 * geometry out from them at the view's UT. A reading that is held, a scene load apart,
 * gives nothing to draw: the circles never state what is held as if it were now.
 */
export function useRendezvousGeometry(
  target: VesselTarget | undefined,
  targetObserved: boolean,
  range: number | undefined,
): RendezvousGeometry {
  const orbitReading = rendezvousTopics.useTelemetry("vessel.orbit");
  const bodiesReading = rendezvousTopics.useTelemetry("trackingStation.bodies");
  const ut = useViewUt()?.valueOf();
  const orbit = standingValue(orbitReading);
  // A time until an event is something to act on, so none is counted from an orbit held by a scene load.
  const loading = heldByLoad(orbitReading);
  const bodies =
    bodiesReading.state === "observed" || bodiesReading.state === "held"
      ? bodiesReading.value.bodies
      : undefined;

  const targetOrbit = target?.orbit ?? undefined;
  const sharesBody =
    targetOrbit !== undefined &&
    orbit !== undefined &&
    targetOrbit.referenceBodyIndex === orbit.referenceBodyIndex;
  const periods = useMemo(() => {
    if (orbit === undefined || !targetOrbit) return null;
    const chaser = elementsOf(orbit);
    const theirs = elementsOf(targetOrbit);
    if (chaser === null || theirs === null) return null;
    return { chaser: orbitalPeriod(chaser), target: orbitalPeriod(theirs) };
  }, [orbit, targetOrbit]);
  const approach = target ? approachOf(target) : null;
  /* The paths reach one lap of the longer orbit and the longest track the circles draw; the approach is asked for on its own. */
  const reachUt =
    ut === undefined || periods === null
      ? undefined
      : ut +
        Math.max(
          periods.chaser ?? OPEN_REACH_S,
          periods.target ?? OPEN_REACH_S,
          OPEN_REACH_S,
        );
  const vantage = useObservedVantage();
  const timeline = useTimelineKey();
  const paths = useRendezvousPaths(
    /* A port is named by its craft here, since the two are on one orbit and taking one as the target asks nothing new. */
    JSON.stringify([
      target?.vesselId,
      target?.bodyIndex,
      orbit?.referenceBodyIndex,
      vantage,
      timeline,
    ]),
    sharesBody ? orbit : undefined,
    sharesBody ? targetOrbit : undefined,
    ut,
    reachUt,
    approach !== null && ut !== undefined && approach.time > ut
      ? approach.time
      : undefined,
  );
  /* Held on the two paths: the outlines and the plane do not move with the instant. */
  const figure = useMemo(() => {
    if (paths.kind !== "paths" || periods === null) return null;
    const from = Math.max(
      paths.chaser.states[0]?.t ?? Number.POSITIVE_INFINITY,
      paths.target.states[0]?.t ?? Number.POSITIVE_INFINITY,
    );
    return Number.isFinite(from)
      ? craftOrbitFigure(paths.chaser, paths.target, from, periods)
      : null;
  }, [paths, periods]);

  return useMemo(() => {
    if (target === undefined) return NONE;
    const targetClass: TargetClass =
      target.kind === TargetKind.Body ? "body" : "craft";
    if (!targetObserved || orbit === undefined || ut === undefined) {
      return { ...NONE, targetClass };
    }
    const central = bodies?.find((b) => b.index === orbit.referenceBodyIndex);
    // Port to port, in the target's frame: the wire gives target minus you, in your orbit frame, which matches the target's within the range.
    const offset = target.orbitRelativePosition;
    const portRelative =
      target.kind === TargetKind.Part && offset ? bare(offset) : undefined;
    const portRange =
      portRelative === undefined
        ? undefined
        : Math.hypot(portRelative.x, portRelative.y, portRelative.z);
    // A target round another body than you draws no Far circle: there is no one frame for both paths.
    const craft =
      paths.kind === "paths" && figure !== null && sharesBody
        ? craftGeometry({
            chaser: paths.chaser,
            target: paths.target,
            figure,
            ut,
            approach: targetClass === "craft" ? approach : null,
            atApproach: paths.atApproach,
            bodyRadius: bodyNumbers(central)?.radius,
            relative:
              portRelative !== undefined &&
              portRange !== undefined &&
              portRange < PORT_FRAME_RANGE_M
                ? [-portRelative.x, -portRelative.y, -portRelative.z]
                : null,
          })
        : null;
    const pathRefusal = paths.kind === "refused" ? paths.refusal : undefined;
    if (targetClass === "craft")
      return { ...NONE, targetClass, craft, pathRefusal };
    const bodyIndex = target.bodyIndex ?? undefined;
    const body = bodies?.find((b) => b.index === bodyIndex);
    const numbers = bodyNumbers(body);
    const patch =
      bodyIndex === undefined ? undefined : patchAround(orbit, bodyIndex);
    const inside = orbit.referenceBodyIndex === bodyIndex;
    const patchValues = patch ? patchNumbers(patch) : null;
    return {
      ...NONE,
      targetClass,
      craft,
      pathRefusal,
      bodyName: body?.name ?? target.name,
      bodyIsMoon:
        body?.parentIndex !== undefined &&
        body.parentIndex !== null &&
        body.parentIndex !== 0,
      rangeInSoi:
        numbers !== null && range !== undefined
          ? range / numbers.soi
          : undefined,
      pathEntersBody: patch !== undefined || inside,
      encounter:
        patchValues !== null && numbers !== null
          ? encounterGeometry(patchValues, numbers, ut)
          : null,
      periapsis: patchValues
        ? {
            inSeconds: loading ? null : timeToPeriapsis(patchValues, ut),
            altitude: patchValues.periapsisAltitude,
          }
        : null,
    };
  }, [
    target,
    targetObserved,
    orbit,
    bodies,
    ut,
    range,
    paths,
    figure,
    sharesBody,
    approach,
    loading,
  ]);
}
