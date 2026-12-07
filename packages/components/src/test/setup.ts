import "@testing-library/jest-dom";
import { PerfBudget } from "@ksp-gonogo/core";
import {
  installActGateStretch,
  installBodyEphemerisStandIn,
  installDomStubs,
  registerLegacyCommsDelayReckoner,
  registerLegacyDockReckoner,
  registerLegacyFlightReckoner,
  registerLegacyLabReckoner,
  registerLegacyOrbitReckoner,
  registerLegacyTargetReckoner,
  registerTargetRosterReckoner,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { setQuantityLocale } from "@ksp-gonogo/ui-kit";
import { muteFixtureEmits } from "./setupStreamFixture";

/*
 * The suites here read the per-branch conic and descent models of vessel.flight
 * and vessel.orbit through the store, as they were written to, not the live
 * run, which needs a worker and a provider the suites do not mount.
 */
registerLegacyFlightReckoner();
registerLegacyOrbitReckoner();
registerLegacyTargetReckoner();
registerLegacyDockReckoner();
registerLegacyLabReckoner();
registerLegacyCommsDelayReckoner();
registerTargetRosterReckoner();

installDomStubs();

// Bodies are placed by the propagation provider, so a widget test gets the stock provider's conic answers.
installBodyEphemerisStandIn();

// Any test pushing a registered PerfBudget over its threshold fails.
PerfBudget.installTestGate();

// `unfed-snapshot-gate` mutes every stream emit through this env var, read here because setupStreamFixture.tsx is also bundled for the browser.
if (process.env.GONOGO_MUTE_FIXTURE_EMITS === "1") muteFixtureEmits();

// Pin the quantity locale so a snapshot matches on any machine.
setQuantityLocale("en-GB");

// Inert unless the act-warning gate sets its variable. Last, so its afterEach is
// ordered ahead of Testing Library's cleanup; see its doc.
await installActGateStretch();
