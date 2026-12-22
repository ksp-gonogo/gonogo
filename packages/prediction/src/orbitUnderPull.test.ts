import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { loadEphemeris } from "./ephemeris";
import { dot, length } from "./math";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { inOrbit } from "./test/inOrbit";
import { PullingBodies } from "./test/pullingBodies";
import type { PlanStep } from "./types";

const UT = 77_560;
const MUN = 2;
const MUN_RADIUS = 200_000;

/** Arrive at the Mun at one height, then take up an orbit at another. */
const steps = (arrival: number, orbit: number): PlanStep[] => [
  {
    id: "mun",
    kind: "transfer",
    inputs: { to: "Mun", arrivalPeriapsis: value("m", arrival) },
  },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Mun", periapsis: value("m", orbit) },
  },
];

async function fly(
  bodies: PullingBodies,
  arrival: number,
  orbit: number,
  then: PlanStep[] = [],
) {
  const base = inOrbit([...steps(arrival, orbit), ...then]);
  if (!base.system) throw new Error("no system");
  const input = {
    ...base,
    system: { ...base.system, ephemeris: await loadEphemeris(base, bodies) },
  };
  const run = await simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
    paths: bodies,
  });
  const system = SolarSystem.of(input);
  if (!system) throw new Error("no system");
  return { run, system };
}

describe("an orbit taken up where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(UT);
  });

  it.each([
    [15_000, 500_000],
    [60_000, 1_500_000],
  ])("from an arrival at %d m is at the %d m asked for", async (arrival, asked) => {
    const { run } = await fly(bodies, arrival, asked);
    const { outcome } = run;
    if (outcome.kind !== "orbit") throw new Error(outcome.kind);
    expect(Math.abs(outcome.apoapsis - asked)).toBeLessThan(asked * 0.01);
    expect(Math.abs(outcome.periapsis - asked)).toBeLessThan(asked * 0.01);
    expect(
      run.steps.find((s) => s.stepId === "orbit")?.reachedAt,
    ).toBeDefined();
  });

  it("is rounded off by a burn lit just before the craft turns at the far side", async () => {
    const { run, system } = await fly(bodies, 60_000, 1_500_000);
    const lit = run.events.find((e) => e.text === "Orbit burn at Mun")?.t ?? 0;
    const past = run.samples
      .filter((s) => s.body === "Mun" && s.t < lit)
      .at(-1);
    if (!past) throw new Error("no coast to the far side");
    const turned = bodies.furthest(
      MUN,
      system.toGame({ pos: past.state.position, vel: past.state.velocity }),
      UT + past.t,
    );
    expect(lit).toBeLessThan(turned.ut - UT);
    expect(lit).toBeGreaterThan(turned.ut - UT - 3);
  });

  it("is reached at 1,500 km up, and then followed down as Kerbin pulls it out of shape", async () => {
    const { run, system } = await fly(bodies, 60_000, 1_500_000, [
      {
        id: "wait",
        kind: "wait",
        inputs: { until: "time elapsed", duration: value("s", 30_000) },
      },
    ]);
    const reached = run.steps.find((s) => s.stepId === "orbit")?.reachedAt;
    if (reached === undefined) throw new Error("orbit not reached");
    const after = run.samples.filter((s) => s.t > reached);
    const heights = after.map((s) => length(s.state.position) - MUN_RADIUS);
    const falling = after.find(
      (s) =>
        s.t > reached + 3_600 && dot(s.state.position, s.state.velocity) < 0,
    );
    if (!falling) throw new Error("no coast after the orbit");
    const low = bodies.closest(
      MUN,
      system.toGame({
        pos: falling.state.position,
        vel: falling.state.velocity,
      }),
      UT + falling.t,
    );
    expect(low.radius - MUN_RADIUS).toBeLessThan(300_000);
    expect(
      Math.abs(Math.min(...heights) - (low.radius - MUN_RADIUS)),
    ).toBeLessThan(1_000);
  });
});
