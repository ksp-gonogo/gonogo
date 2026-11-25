import "@testing-library/jest-dom";
import "@testing-library/react"; // ensures IS_REACT_ACT_ENVIRONMENT is set before any test runs
import { PerfBudget } from "@ksp-gonogo/core";
import {
  installActGateStretch,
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
import { afterEach } from "vitest";
import { setDefaultShareCodeForTests } from "../peer/hostDefaults";
import { setChosenSitrepVantage } from "../telemetry/sitrepRuntime";
import { installGonogoHost } from "../uplinks/host";
import { answerReleaseCheck } from "./releaseAnswer";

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

// The facade-sealed Uplink client packages resolve their stateful surface
// (registerComponent, hooks, ...) through the injected gonogo
// host: the same one main.tsx installs at boot. App integration tests that
// import a real sealed client self-register at module load and would throw
// "the gonogo host has not been installed" without this. Install the real
// host so those imports resolve to the real core singletons, matching prod.
installGonogoHost();

/* A host is given its join code by the game's host record; a test that starts
   one with no game behind it hosts under this. */
setDefaultShareCodeForTests("TEST23");

/* The command centre a screen chose is kept for the life of the page, which in a
   suite is the whole file, so each test starts with none chosen. */
afterEach(() => setChosenSitrepVantage(undefined));

// Soft-cap regression gate: any test that pushes a registered PerfBudget
// over its threshold fails. See PerfBudget.installTestGate for opt-out.
PerfBudget.installTestGate();

// Pin the locale every quantity is written in. It defaults to the READER's
// locale, which is right for an operator and wrong for a snapshot: a render on
// a French machine has to match one on an American CI runner.
setQuantityLocale("en-GB");

await answerReleaseCheck();

// Inert unless the act-warning gate sets its variable. Last, so its afterEach is
// ordered ahead of Testing Library's cleanup; see its doc.
await installActGateStretch();
