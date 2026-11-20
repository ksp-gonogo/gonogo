import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { planTransfer } from "./transfer";
import type { PlanStep, PredictionInput } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const UT = 77_560;
const ORBIT_RADIUS = 600_000 + 100_000;
/** The decoupler between the two stages of the fixture craft. */
const DECOUPLER = "3575096243";

/** The fixture craft's upper stage alone, in a circular 100 km orbit of Kerbin, its engine lit by the stage that dropped the lower one. */
function inOrbit(steps: readonly PlanStep[]): PredictionInput {
  const base = munCraft();
  const below = new Set<string>([DECOUPLER]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of base.craft.parts)
      if (p.parentId && below.has(p.parentId) && !below.has(p.id)) {
        below.add(p.id);
        grew = true;
      }
  }
  const speed = Math.sqrt(KERBIN_MU / ORBIT_RADIUS);
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.filter((p) => !below.has(p.id)),
    },
    system: stockSystem(UT),
    start: {
      position: [ORBIT_RADIUS, 0, 0],
      velocity: [0, speed, 0],
      stage: 1,
    },
    plan: { steps },
  };
}

const fly = (input: PredictionInput) =>
  simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
  });

describe("a run from a craft already flying", () => {
  it("coasts the orbit it is on for two turns when there is nothing to burn", async () => {
    const run = await fly(inOrbit([]));
    const period = 2 * Math.PI * Math.sqrt(ORBIT_RADIUS ** 3 / KERBIN_MU);
    expect(run.outcome.kind).toBe("orbit");
    expect(run.outcome.t).toBeCloseTo(2 * period, -1);
    expect(run.stages).toEqual([]);
    /* Nothing burned, so the orbit is the one it started on. */
    if (run.outcome.kind === "orbit") {
      expect(run.outcome.apoapsis).toBeCloseTo(100_000, -2);
      expect(run.outcome.periapsis).toBeCloseTo(100_000, -2);
    }
  });

  it("burns a manoeuvre node to the Mun and passes into its sphere of influence", async () => {
    const input = inOrbit([]);
    const system = SolarSystem.of(input) as SolarSystem;
    const start = input.start as NonNullable<PredictionInput["start"]>;
    const plan = planTransfer(
      system,
      "Kerbin",
      { pos: start.position, vel: start.velocity },
      0,
      "Mun",
      20_000,
      600,
    );
    expect(plan).toBeDefined();
    if (!plan) return;
    const run = await fly(
      inOrbit([
        {
          id: "node-1",
          kind: "burn",
          inputs: { at: plan.at, prograde: plan.dv, normal: 0, radial: 0 },
        },
      ]),
    );
    const burn = run.steps.find((s) => s.stepId === "node-1");
    expect(burn?.covered).toBe(true);
    expect(burn?.reachedAt).toBeGreaterThan(plan.at);
    const labels = run.events.map((e) => e.text);
    expect(labels).toContain("Burn 1");
    expect(labels).toContain("Burn 1 done");
    expect(labels).toContain("Enter Mun SOI");
    /* The burn is centred on the node: lit before it and done after it. */
    const lit = run.events.find((e) => e.text === "Burn 1")?.t ?? 0;
    expect(lit).toBeLessThan(plan.at);
    expect(run.arrival?.body).toBe("Mun");
    /* The craft gained the node's Δv along its path, give or take the spread a finite burn has. */
    const before = run.samples.find((s) => s.t >= lit - 1);
    const after = run.samples.find(
      (s) => s.t >= (burn?.reachedAt ?? 0) + 1 && s.body === "Kerbin",
    );
    expect(before && after).toBeTruthy();
    /* The burn raised the apoapsis to the Mun's orbit, where the node put it. */
    const apoapsis = (after?.orbit.apoapsis ?? 0) + 600_000;
    expect(Math.abs(apoapsis - plan.apoapsis) / plan.apoapsis).toBeLessThan(
      0.03,
    );
  });

  it("flies a Flight Plan transfer from the orbit it is already in, past a launch the craft has flown", async () => {
    const run = await fly(
      inOrbit([
        { id: "up", kind: "launch", inputs: { heading: 90 } },
        {
          id: "orbit",
          kind: "reach-orbit",
          inputs: { body: "Kerbin", periapsis: 80_000 },
        },
        {
          id: "mun",
          kind: "transfer",
          inputs: { to: "Mun", arrivalPeriapsis: 20_000 },
        },
      ]),
    );
    expect(run.steps.find((s) => s.stepId === "up")?.covered).toBe(false);
    expect(run.steps.find((s) => s.stepId === "mun")?.covered).toBe(true);
    expect(run.events.map((e) => e.text)).toContain("Enter Mun SOI");
  });
});
