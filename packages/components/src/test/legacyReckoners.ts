import {
  registerLegacyCommsDelayReckoner,
  registerLegacyDockReckoner,
  registerLegacyFlightReckoner,
  registerLegacyLabReckoner,
  registerLegacyOrbitReckoner,
  registerLegacyTargetReckoner,
  registerTargetRosterReckoner,
} from "@ksp-gonogo/sitrep-sdk/testing";

/** The per-branch models a widget test reads, in place of the live run's. */
export function registerLegacyReckoners(): void {
  registerLegacyFlightReckoner();
  registerLegacyOrbitReckoner();
  registerLegacyTargetReckoner();
  registerLegacyDockReckoner();
  registerLegacyLabReckoner();
  registerLegacyCommsDelayReckoner();
  registerTargetRosterReckoner();
}
