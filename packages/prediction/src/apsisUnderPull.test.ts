import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem, type State } from "./conic";
import { loadEphemeris } from "./ephemeris";
import type { PathSource } from "./flightPaths";
import { dot } from "./math";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { inOrbit, ORBIT_RADIUS } from "./test/inOrbit";
import { PullingBodies } from "./test/pullingBodies";
import type { PlanStep, PredictionInput } from "./types";

const UT = 77_560;
const KERBIN_MU = 3_531_600_000_000;
/** The radius of an apoapsis 46,400 km up, far enough out for the Mun to move it by hours. */
const HIGH = 47_000_000;
/** Seconds a wait may end from the moment the craft turns. */
const TOLERANCE = 5;

type Apsis = "apoapsis" | "periapsis";

const wait = (until: Apsis): PlanStep => ({
  id: "wait",
  kind: "wait",
  inputs: { until },
});
const burn = (moment: Apsis): PlanStep => ({
  id: "burn",
  kind: "burn",
  inputs: {
    moment,
    prograde: value("m/s", 20),
    normal: value("m/s", 0),
    radial: value("m/s", 0),
  },
});

/** The speed at `radius` on the orbit between the parking orbit's radius and `HIGH`. */
const speedAt = (radius: number) =>
  Math.sqrt(KERBIN_MU * (2 / radius - 2 / (ORBIT_RADIUS + HIGH)));

/** A craft a little past the periapsis or the apoapsis of the high orbit, with `steps` to fly. */
function onHighOrbit(steps: PlanStep[], at: Apsis): PredictionInput {
  const radius = at === "periapsis" ? ORBIT_RADIUS : HIGH;
  return {
    ...inOrbit(steps),
    start: {
      position: [radius, 0, 0],
      velocity: [at === "periapsis" ? 1 : -1, speedAt(radius), 0],
      stage: 1,
    },
  };
}

async function fly(base: PredictionInput, source: PathSource) {
  if (!base.system) throw new Error("no system");
  const input = {
    ...base,
    system: { ...base.system, ephemeris: await loadEphemeris(base, source) },
  };
  return simulate(input, {
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
    paths: source,
  });
}

/** The run time at which the craft of `input`, left to coast, next turns at `apsis`. */
function turnsAt(
  bodies: PullingBodies,
  input: PredictionInput,
  apsis: Apsis,
): number {
  const system = SolarSystem.of(input);
  if (!system || !input.start) throw new Error("no system");
  const before = ({ pos, vel }: State) =>
    apsis === "apoapsis" ? dot(pos, vel) > 0 : dot(pos, vel) < 0;
  let state = system.toGame({
    pos: input.start.position,
    vel: input.start.velocity,
  });
  let at = UT;
  for (let h = 60; h > 0.01; h /= 2) {
    for (;;) {
      const next = bodies.carry(state, at, at + h);
      if (!before(next)) break;
      state = next;
      at += h;
    }
  }
  return at - UT;
}

describe("the next apsis where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(UT);
  });

  it.each([
    ["apoapsis", "periapsis"],
    ["periapsis", "apoapsis"],
  ] as const)("ends a wait for %s where the craft turns", async (apsis, from) => {
    const input = onHighOrbit([wait(apsis)], from);
    const run = await fly(input, bodies);
    const reached = run.steps.find((s) => s.stepId === "wait")?.reachedAt;
    expect(
      Math.abs((reached ?? 0) - turnsAt(bodies, input, apsis)),
    ).toBeLessThan(TOLERANCE);
  });

  it("lights a burn at apoapsis just before the craft turns", async () => {
    const input = onHighOrbit([burn("apoapsis")], "periapsis");
    const run = await fly(input, bodies);
    const turned = turnsAt(bodies, input, "apoapsis");
    const lit = run.events.find((e) => e.text === "Fixed Δv burn 1")?.t ?? 0;
    expect(lit).toBeLessThan(turned);
    expect(lit).toBeGreaterThan(turned - 60);
  });

  it("does not end a wait whose path stops before the craft turns", async () => {
    const stopped: PathSource = {
      bodies: bodies.bodies,
      paths: async (asks) =>
        (await bodies.paths(asks)).map((answer) =>
          answer.kind === "integrated"
            ? {
                ...answer,
                states: answer.states.filter((s, n) => !n || s.ut < UT + 9_000),
              }
            : answer,
        ),
    };
    const run = await fly(
      onHighOrbit([wait("apoapsis")], "periapsis"),
      stopped,
    );
    expect(run.steps.find((s) => s.stepId === "wait")?.reachedAt).toBe(
      undefined,
    );
  }, 240_000);
});
