import type { ReckoningDecline } from "../reading";
import { orbitsBy } from "./path-source-state";

/*
 * Every sentence shown while what works out where a craft or body goes has not
 * answered, kept together so their wording is chosen in one place. Each names
 * that author through `orbitsBy`, an Uplink's name or "the game", and reads it
 * when the sentence is built so a name that arrives late is still spoken.
 */

/** A path asked of whatever works out orbits and not yet answered. */
export const waitingForPath = (): ReckoningDecline => ({
  reason: "input-absent",
  input: "system.trajectory.fromState",
  resolvesByWaiting: true,
  note: `Waiting for ${orbitsBy()}'s path.`,
});

/** Nothing set to work out a path. */
export const noPathSource = (): ReckoningDecline => ({
  reason: "input-absent",
  input: "system.trajectory.fromState",
  note: "Nothing is set to work out where the craft goes.",
});

/** A body a frame is built on that has not been placed yet, though nothing says it cannot be. */
export const bodiesNotYetPlaced = (): ReckoningDecline => ({
  reason: "input-absent",
  input: "trackingStation.bodies.statesAt",
  resolvesByWaiting: true,
  note: `Waiting for ${orbitsBy()} to place the bodies.`,
});

/** A body whose own path has not been placed yet. */
export const bodyNotYetPlaced = (): ReckoningDecline => ({
  reason: "input-absent",
  input: "trackingStation.bodies.statesAt",
  resolvesByWaiting: true,
  note: `Waiting for ${orbitsBy()} to place the body.`,
});
