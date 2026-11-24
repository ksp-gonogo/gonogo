import type { ReckoningDecline } from "../reading";

/*
 * Every sentence shown while the propagation provider has not answered, kept
 * together so their wording is chosen in one place.
 */

/** A path asked of the provider and not yet answered. */
export const WAITING_FOR_PATH: ReckoningDecline = {
  reason: "input-absent",
  input: "system.trajectory.fromState",
  resolvesByWaiting: true,
  note: "Waiting for the propagation provider's path.",
};

/** No provider to ask a path of. */
export const NO_PATH_SOURCE: ReckoningDecline = {
  reason: "input-absent",
  input: "system.trajectory.fromState",
  note: "No propagation provider is available to draw this path.",
};

/** A body a frame is built on that the provider has not placed yet, though nothing says it cannot be. */
export const BODIES_NOT_YET_PLACED: ReckoningDecline = {
  reason: "input-absent",
  input: "trackingStation.bodies.statesAt",
  resolvesByWaiting: true,
  note: "Waiting for the propagation provider to place the bodies.",
};

/** A body whose own path the provider has not placed yet. */
export const BODY_NOT_YET_PLACED: ReckoningDecline = {
  reason: "input-absent",
  input: "trackingStation.bodies.statesAt",
  resolvesByWaiting: true,
  note: "Waiting for the propagation provider to place the body.",
};
