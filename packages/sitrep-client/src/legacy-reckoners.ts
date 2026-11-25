import {
  registerCoreReckoners,
  registerLegacyFlightReckoner,
  registerLegacyOrbitReckoner,
  registerLegacyTargetReckoner,
} from "./reckoners";

/**
 * Core's reckoners with the per-branch `vessel.flight` and `vessel.orbit`
 * models in place of the live run's, for a test of one of those branches.
 */
export function registerLegacyCoreReckoners(): void {
  registerCoreReckoners();
  registerLegacyFlightReckoner();
  registerLegacyOrbitReckoner();
  registerLegacyTargetReckoner();
}
