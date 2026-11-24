import { PerfBudget } from "./src/perf/PerfBudget";
import { installBodyEphemerisStandIn } from "./src/testing/body-ephemeris-stand-in";
import { installActGateStretch } from "./src/testing/install-act-gate-stretch";

// Soft-cap regression gate: any test that pushes a registered PerfBudget
// over its threshold fails. See PerfBudget.installTestGate for opt-out.
PerfBudget.installTestGate();

// Bodies are placed by the propagation provider, so a test gets the stock provider's conic answers.
installBodyEphemerisStandIn();

// Inert unless the act-warning gate sets its variable. It sits outside `src` so the
// published package does not carry it.
await installActGateStretch();
