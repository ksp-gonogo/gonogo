import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import type { Pilot, PilotState } from "./providers";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const UT = 77_560;
const toTheMun: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
  },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
  },
  {
    id: "mun",
    kind: "transfer",
    inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
  },
  {
    id: "capture",
    kind: "reach-orbit",
    inputs: { body: "Mun", periapsis: value("m", 10_000) },
  },
  { id: "land", kind: "land", inputs: { on: "Mun" } },
];

describe("the pilot's landing burn", () => {
  const input: PredictionInput = {
    ...munCraft(),
    system: stockSystem(UT),
    plan: { steps: toTheMun },
  };

  it("is told the lit engines' exhaust velocity and the mass they burn down to", async () => {
    const seen: PilotState[] = [];
    const plan = planPilot(input.body, input.system);
    const watching: Pilot = {
      ...plan,
      begin: (...args) => {
        const run = plan.begin(...args);
        return Object.assign(Object.create(run), {
          step: (s: PilotState) => {
            seen.push(s);
            return run.step(s);
          },
        });
      },
    };
    await simulate(
      { ...input, plan: { steps: toTheMun.slice(0, 1) } },
      { paths: keplerPaths, aero: stockAero, pilot: watching },
    );
    const burning = seen.find((s) => s.availableThrust > 0);
    if (!burning?.exhaustVelocity || !burning.burnoutMass)
      throw new Error("no engine figures");
    expect(burning.exhaustVelocity).toBeGreaterThan(1_000);
    expect(burning.exhaustVelocity).toBeLessThan(10_000);
    expect(burning.burnoutMass).toBeGreaterThan(0);
    expect(burning.burnoutMass).toBeLessThan(burning.mass);
  }, 60_000);

  it("lights later than a constant deceleration would, as the craft lightens through the burn", async () => {
    const run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
    });
    const lit = run.events.find((e) => e.text.startsWith("Landing burn"));
    if (!lit) throw new Error("no landing burn");
    const at = run.samples.find((s) => s.t >= lit.t);
    if (!at) throw new Error("no sample at the burn");
    const r = 200_000 + at.flight.altitudeAsl;
    const g = at.orbit.mu / (r * r);
    const accel = at.propulsion.availableThrust / at.propulsion.totalMass;
    const constantStop = at.flight.surfaceSpeed ** 2 / (2 * (accel - g));
    expect(at.flight.altitudeAsl).toBeLessThan(constantStop + 100 - 50);
    expect(run.steps.find((s) => s.stepId === "land")?.reachedAt).toBeDefined();
    if (run.outcome.kind !== "impact") throw new Error(run.outcome.kind);
    expect(run.outcome.speed).toBeLessThan(6);
  }, 60_000);
});
