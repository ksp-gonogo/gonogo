import { logger } from "@ksp-gonogo/logger";
import {
  type BodyRadiusTable,
  bodyRadiusOf,
  type OrbitalSolve,
  solveOrbitStatedAt,
  solveSelfOrbit,
  useFrameViewUt,
  useStream,
} from "@ksp-gonogo/sitrep-client";
import { deriveReading, type Reading } from "@ksp-gonogo/sitrep-sdk";
import { LIVE_RUN_INPUT, useTelemetry } from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useMemo, useRef } from "react";

const reckonLog = logger.tag("orbit:reckon");

/** What a reckoning says where the live run does not reach the instant asked about. */
const NOT_COVERED = {
  status: "declined",
  declined: { reason: "input-absent", input: LIVE_RUN_INPUT },
} as const;

/**
 * The self vessel's orbit solved at the received edge: apsides, their
 * altitudes, the two apsis countdowns, true anomaly, period, orbital radius and
 * which apsis comes next.
 *
 * `null` means there is no solve to draw, and it is the same answer for three
 * different situations on purpose: no elements have arrived, they arrived and
 * stopped being current with no model to carry them forward, or the model
 * withdrew. A caller has nothing different to say about the three, because in
 * all of them the honest thing on screen is the absence.
 *
 * Under physics the model refuses to advance, and a current observation is
 * still solved at its own epoch, its countdowns taken from the game's own and
 * run down to the received edge; see `solveSelfOrbit`.
 *
 * ## The model's refusal is the gate, and it is wider than "under physics"
 *
 * `vessel.orbit` carries a conic that declines rather than answering when
 * advancing these elements would be wrong, and this asks it before solving
 * anything. It refuses under physics, where the elements are osculating and the
 * craft is being pushed by something a conic does not model; past an SOI
 * transition, where the current patch is about a different body; below the
 * atmosphere interface, where drag decides the trajectory; past the reach the
 * propagation provider stated; and where no provider vouched for these elements
 * being a conic at all.
 *
 * Only the first of those withheld a figure before. The other four drew a
 * confident apoapsis computed from elements nothing was propagating, which is
 * worst exactly where an operator leans on it hardest.
 *
 * ## Per-field absence is the solve's own, and passes through
 *
 * A `null` field inside a returned solve is a different statement: the orbit is
 * there and that quantity does not exist on it, an apoapsis on a hyperbolic
 * trajectory being the standing case. Both altitudes answer `undefined` while
 * the reference body's radius cannot be resolved, which is `bodyRadiusOf`'s
 * three-way discipline reaching the drawing site intact.
 */
export function useOrbitSolve(): OrbitalSolve | null {
  const reading = useTelemetry("vessel.orbit");
  const bodiesReading = useStream<BodyRadiusTable>("trackingStation.bodies");
  // The roster does not decay, and a tombstone is the one null it answers.
  const bodies =
    bodiesReading.state === "observed" || bodiesReading.state === "held"
      ? bodiesReading.value
      : bodiesReading.state === "absent"
        ? null
        : undefined;
  const solveUt = useFrameViewUt();

  /*
   * A held reading still carries its elements, and they are constants of the
   * orbit rather than figures that go out of date, so it is as good a starting
   * point as an observed one. Whether they may be ADVANCED is the reckoning's
   * answer, which `solveSelfOrbit` asks.
   */
  const reckoning = reading.reckoning;
  const observed =
    reading.state === "observed" || reading.state === "held"
      ? reading.value
      : undefined;
  /*
   * Where the model carried the craft onto another body's patch, the elements
   * to solve are that patch's, which the reckoning holds and the observation
   * does not.
   */
  const elements = useMemo(
    () =>
      observed !== undefined && reckoning.status === "available"
        ? { ...observed, ...reckoning.value }
        : observed,
    [observed, reckoning],
  );

  const declinedReason =
    reckoning.status === "declined" ? reckoning.declined.reason : undefined;
  const declinedNote =
    reckoning.status === "declined" ? reckoning.declined.note : undefined;
  const lastLogged = useRef<string>();
  useEffect(() => {
    const summary = `${reading.state}/${reckoning.status}/${declinedReason ?? "-"}`;
    if (lastLogged.current === summary) return;
    lastLogged.current = summary;
    reckonLog.debug("vessel.orbit reckoning changed", {
      state: reading.state,
      status: reckoning.status,
      declined: declinedReason,
      note: declinedNote,
      validAt: reading.state === "observed" ? String(reading.atUt) : undefined,
      viewUt: solveUt === undefined ? undefined : String(solveUt),
      referenceBodyIndex: observed?.referenceBodyIndex,
    });
  });

  /* Memoised on the frame's own inputs: a Kepler solve per widget per render
     is the cost otherwise, and several widgets read this. */
  const observedAtUt = reading.state === "observed" ? reading.atUt : undefined;
  return useMemo(
    () =>
      solveSelfOrbit(elements, reckoning, bodies, solveUt, observedAtUt) ??
      /* The run answers for the craft's present and may still start after the instant shown, where the observation stands on its own. */
      (reckoning.status === "available"
        ? solveSelfOrbit(observed, NOT_COVERED, bodies, solveUt, observedAtUt)
        : null),
    [elements, observed, reckoning, bodies, solveUt, observedAtUt],
  );
}

/**
 * The self vessel's solve as a {@link Reading}: the observation solved at the
 * received edge, and the conic's own answer solved at the instant it reckoned
 * to, so a figure at the craft's present is drawn only where the model carried
 * the orbit there. Pick a figure off it with `pickReading`.
 */
export function useOrbitSolveReading(): Reading<OrbitalSolve> {
  const reading = useTelemetry("vessel.orbit");
  const bodiesReading = useStream<BodyRadiusTable>("trackingStation.bodies");
  const bodies =
    bodiesReading.state === "observed" || bodiesReading.state === "held"
      ? bodiesReading.value
      : bodiesReading.state === "absent"
        ? null
        : undefined;
  const observed = useOrbitSolve();
  return useMemo(
    () =>
      deriveReading(
        reading,
        () => observed ?? undefined,
        (orbit, atUt) => solveOrbitStatedAt(orbit, atUt, bodies) ?? undefined,
      ),
    [reading, observed, bodies],
  );
}
