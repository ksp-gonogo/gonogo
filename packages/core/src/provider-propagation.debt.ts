/**
 * What the provider-propagation scan finds and lets stand, by
 * `<file>#<function>`, each with the reason it stands.
 */

/** Calls that turn elements into a state at their own epoch, so nothing moves through time. */
export const PROPAGATION_ALLOWED: Readonly<Record<string, string>> = {
  "packages/prediction/src/ephemeris.ts#stateOn":
    "Another craft's elements turned into a state at their own epoch, as the seed the provider is asked from",
};

/**
 * Core moving an orbit through time itself, where the tree held it when the
 * scan was written. Shrink-only: an entry is deleted when its call goes, and
 * nothing is added without the operator.
 */
export const PROPAGATION_DEBT: Readonly<Record<string, string>> = {
  "packages/prediction/src/conic.ts#stateOn":
    "Inside the conic coast itself, and the bodies' and other craft's places when no provider table is held",
  "packages/prediction/src/flight.ts#stateOn":
    "A craft in flight's start, carried from its elements' epoch to the game's now on the conic",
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
};
