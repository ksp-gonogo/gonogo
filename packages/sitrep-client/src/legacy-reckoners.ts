import {
  registerLegacyCommsDelayReckoner,
  registerLegacyDockReckoner,
  registerLegacyFlightReckoner,
  registerLegacyLabReckoner,
  registerLegacyOrbitReckoner,
  registerLegacyTargetReckoner,
  registerTargetRosterReckoner,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { registerCoreReckoners } from "./reckoners";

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
  registerTargetRosterReckoner();
}
