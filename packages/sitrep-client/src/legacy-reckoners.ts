import {
  registerCoreReckoners,
  registerLegacyCommsDelayReckoner,
  registerLegacyDockReckoner,
  registerLegacyFlightReckoner,
  registerLegacyLabReckoner,
  registerLegacyOrbitReckoner,
  registerLegacyTargetReckoner,
} from "./reckoners";

/**
 * Core's reckoners with the per-branch `vessel.flight`, `vessel.orbit`, `vessel.target`, `vessel.dock` and `science.lab`
 * models in place of the live run's, for a test of one of those branches.
 */
export function registerLegacyCoreReckoners(): void {
  registerCoreReckoners();
  registerLegacyFlightReckoner();
  registerLegacyOrbitReckoner();
  registerLegacyTargetReckoner();
  registerLegacyDockReckoner();
  registerLegacyLabReckoner();
  registerLegacyCommsDelayReckoner();
}
