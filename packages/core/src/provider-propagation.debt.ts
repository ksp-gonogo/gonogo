/**
 * What the provider-propagation scan finds and lets stand, by
 * `<file>#<function>`, each with the reason it stands.
 */

/** Calls that turn elements into a state at their own epoch, so nothing moves through time. */
export const PROPAGATION_ALLOWED: Readonly<Record<string, string>> = {
  "packages/prediction/src/ephemeris.ts#stateOn":
    "A craft's elements turned into a state at their own epoch, as the seed the provider is asked from",
};

/**
 * Core moving an orbit through time itself, where the tree held it when the
 * scan was written. Shrink-only: an entry is deleted when its call goes, and
 * nothing is added without the operator.
 */
export const PROPAGATION_DEBT: Readonly<Record<string, string>> = {
  "packages/prediction/src/encounter.ts#stateOn":
    "The body-to-body transfer search finds its encounter on the craft's conic",
  "packages/components/src/GroundTrack/modelledSpread.ts#predictGroundTrack":
    "Ground Track draws the spread of the modelled track from its own conic",
  "packages/components/src/GroundTrack/useGroundTrackPrediction.ts#predictGroundTrack":
    "Ground Track predicts the craft's track ahead from its own conic",
  "packages/components/src/GroundTrack/useModelledPosition.ts#predictGroundTrack":
    "Ground Track places the craft between telemetry samples from its own conic",
  "packages/components/src/Rendezvous/geometry/craft.ts#orbitPoints":
    "Rendezvous draws both orbits from their own conics",
  "packages/components/src/Rendezvous/geometry/craft.ts#stateAt":
    "Rendezvous places the chaser and the target from their own conics",
  "packages/components/src/Rendezvous/geometry/kepler.ts#stateAt":
    "Rendezvous finds closest approach on both craft's own conics",
  "packages/components/src/Rendezvous/geometry/kepler.ts#solveKepler":
    "Rendezvous holds its own Kepler solver, a second copy of the SDK's",
  "packages/components/src/Rendezvous/geometry/encounter.ts#trueAnomalyAt":
    "Rendezvous holds its own Kepler solver for the craft's true anomaly on a patch",
  "packages/components/src/LandingStatus/orbitImpact.ts#solveAnomalies":
    "Landing Status solves the coast's surface crossing from the craft's own elements",
  "packages/components/src/ManeuverPlanner/transferPlan.ts#solve":
    "Maneuver Planner steps the craft and both bodies to many future times in its transfer search",
  "packages/components/src/TransferWindow/transferData.ts#solve":
    "Transfer Window steps both bodies from their own elements when the provider cannot give the whole grid",
  "packages/core/src/calc/maneuver.ts#solveConic":
    "Maneuver Planner carries the craft from now to the burn time for its burn projection and drag handle",
  "packages/prediction/src/conic.ts#solveAnomalies":
    "The conic coast's own step, and the timing of a periapsis it is asked for",
  "packages/prediction/src/orbit.ts#solveAnomalies":
    "The time to the next apsides, found from the craft's elements stepped to the instant asked",
  "mod/sitrep-sdk/src/spine/body-derivations.ts#solveAnomalies":
    "A body's true anomaly at a time, from its catalogue elements",
  "mod/sitrep-sdk/src/spine/body-pose.ts#solve":
    "Where every body is at a time, from its catalogue elements, whatever the provider says it holds to",
  "mod/sitrep-sdk/src/spine/reference-frame.ts#solve":
    "The chain of body positions a frame is built on, from catalogue elements",
  "mod/sitrep-sdk/src/spine/orbit-patches.ts#solveConic":
    "A craft's state and the points sampled along a patch, from the patch's own elements",
  "mod/sitrep-sdk/src/spine/orbit-trajectory.ts#solve":
    "The orbit curve drawn ahead of the craft, stepped from its elements",
  "mod/sitrep-sdk/src/spine/orbit-trajectory.ts#solveAnomalies":
    "The orbit curve's sample spacing, found by stepping the elements",
  "mod/sitrep-sdk/src/spine/orbit-trajectory.ts#solveEccentricAnomaly":
    "The orbit curve places its samples by solving Kepler's equation itself",
  "mod/sitrep-sdk/src/spine/orbit-trajectory.ts#instantsEvenInEccentricAnomaly":
    "The orbit curve holds its own iterative solver for Kepler's equation",
  "mod/sitrep-sdk/src/spine/use-phase-angle.ts#solve":
    "The phase-angle readout places the vessel at the reckoned time from its elements",
  "packages/app/src/maneuverTriggers/ManeuverTriggerHostService.ts#solveOrbit":
    "Maneuver triggers solve the target's orbit figures at the reckoned time from its own elements",
  "packages/components/src/ManeuverPlanner/LocalManeuverTriggerService.ts#solveOrbit":
    "Maneuver triggers solve the craft's orbit figures at the reckoned time from its own elements",
  "packages/components/src/ManeuverPlanner/usePlannerTelemetry.ts#solveOrbit":
    "Maneuver Planner solves the craft's orbit figures at the reckoned time from its own elements",
  "packages/components/src/TrackingStation/projection.ts#systemInstantAt":
    "Tracking Station projects the system from body positions stepped from catalogue elements",
  "packages/components/src/TrackingStation/recordedFlownCraft.ts#deriveTrueAnomalyDeg":
    "Tracking Station places a recorded craft on its orbit by stepping its elements",
  "packages/components/src/TrackingStation/systemEntities.ts#deriveTrueAnomalyDeg":
    "Tracking Station places each body and craft on its orbit by stepping its elements",
  "packages/components/src/TrackingStation/targetOrbit.ts#solveOrbit":
    "Tracking Station solves the target's orbit figures from its own elements",
  "packages/components/src/shared/craftOnOrbit.ts#solveOrbit":
    "Orbit figures for a craft at a reckoned time, from its own elements",
  "packages/components/src/shared/orbitSpread.ts#solveOrbit":
    "The orbit spread band solves the craft's orbit at the reckoned time from its own elements",
  "packages/core/src/hooks/useOrbitSolve.ts#solveOrbit":
    "The orbit figures hook solves the craft's orbit at the reckoned time from its own elements",
};

/**
 * The SDK's delay reckoning: carrying a reading's elements to the instant the
 * command centre is showing, inside the horizon the provider states with the
 * reading. Whether these stand as the provider's own answer or stay debt is
 * undecided. Shrink-only like the list above.
 */
export const PROPAGATION_DEBT_DELAY_RECKONING: Readonly<
  Record<string, string>
> = {
  "mod/sitrep-sdk/src/spine/core-reckoners.ts#propagateVesselOrbit":
    "The flight, apsis and speed reckoners carry the elements to the instant shown",
  "mod/sitrep-sdk/src/spine/core-reckoners.ts#trySolveAnomalies":
    "The orbit reckoner carries the mean anomaly to the instant shown",
  "mod/sitrep-sdk/src/spine/kepler-reckoning.ts#solve":
    "The wrapper the reckoners call to step elements, with no logic of its own",
  "mod/sitrep-sdk/src/spine/kepler-reckoning.ts#solveAnomalies":
    "The wrapper the reckoners call for anomalies, with no logic of its own",
  "mod/sitrep-sdk/src/spine/kepler-reckoning.ts#trySolve":
    "The admissibility gate and the wrapper step the elements to the instant shown",
  "mod/sitrep-sdk/src/spine/kepler-reckoning.ts#trySolveAnomalies":
    "The admissibility gate tests whether the periapsis has been passed at the instant shown",
  "mod/sitrep-sdk/src/spine/comms-delay-reckoning.ts#trySolve":
    "The one-way delay reckoner places the craft at the instant shown",
  "mod/sitrep-sdk/src/spine/comms-path-geometry.ts#trySolve":
    "The comms path places an orbiting peer at the instant shown",
  "mod/sitrep-sdk/src/spine/target-range-reckoning.ts#trySolve":
    "The target range reckoner places the target at the instant shown",
  "mod/sitrep-sdk/src/spine/orbital-solve.ts#trySolve":
    "The orbit figures (apsides, period, altitude) are evaluated at the instant shown",
  "mod/sitrep-sdk/src/spine/orbital-solve.ts#trySolveAnomalies":
    "The orbit figures' true anomaly is evaluated at the instant shown",
  "mod/sitrep-sdk/src/spine/powered-reckoning.ts#solve":
    "The burn reckoner seeds its integration and measures thrust between two readings",
  "mod/sitrep-sdk/src/spine/past-track.ts#solve":
    "The past track moves each stored sample's elements to the sample's own time",
};
