import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem, type State } from "./conic";
import { loadEphemeris } from "./ephemeris";
import { add, DEG, dot, length, sub, type Vec3 } from "./math";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import {
  groundRotationOf,
  type SuicideBurnInputs,
  solveSuicideBurn,
} from "./solveLanding";
import { inOrbit } from "./test/inOrbit";
import { PullingBodies } from "./test/pullingBodies";
import type { SuppliedCoast } from "./types";

const UT = 77_560;
const MUN = 2;
const MU = 65_138_397_520.78069;
const RADIUS = 200_000;
const PERIOD = 138_984.37657447575;

/** Just past the top of a fall that comes down on the Mun, `degrees` round from the direction the axes start at. */
function falling(altitude: number, across: number, degrees: number): State {
  const [c, s] = [Math.cos(degrees * DEG), Math.sin(degrees * DEG)];
  const r = RADIUS + altitude;
  return {
    pos: [r * c, r * s, 0],
    vel: [-5 * c - across * s, -5 * s + across * c, 0],
  };
}

const overGround = ({ pos, vel }: State): Vec3 => {
  const turn = (2 * Math.PI) / PERIOD;
  return sub(vel, [-turn * pos[1], turn * pos[0], 0]);
};

/** The craft of `s` as the burn solve reads it. */
function inputsOf(s: State): SuicideBurnInputs {
  const r = length(s.pos);
  const ground = overGround(s);
  return {
    heightFromTerrain: r - RADIUS,
    altitudeAsl: r - RADIUS,
    verticalSpeed: dot(s.pos, s.vel) / r,
    surfaceSpeed: length(ground),
    mu: MU,
    bodyRadius: RADIUS,
    availableThrust: 60,
    totalMass: 4,
    exhaustVelocity: 345 * 9.80665,
    burnoutMass: 1,
    rotation: groundRotationOf(PERIOD, s.pos, ground),
  };
}

describe("a landing solved where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(UT);
  });

  /** The craft's path about the Mun, a point every `gap` seconds. */
  async function pathOf(s: State, seconds: number, gap = 10) {
    const [answer] = await bodies.paths([
      {
        bodyIndex: MUN,
        mu: MU,
        ut: UT,
        toUt: UT + seconds,
        pos: s.pos,
        vel: s.vel,
        maxPoints: Math.round(seconds / gap) + 1,
      },
    ]);
    if (answer.kind === "refused") throw new Error(answer.refusal);
    const path: SuppliedCoast = {
      t: 0,
      body: "Mun",
      integrated: true,
      states: answer.states.map((p) => ({
        t: p.ut - UT,
        pos: p.pos,
        vel: p.vel,
      })),
    };
    return path;
  }

  it.each([
    [60_000, 420, 0],
    [60_000, 420, 90],
    [400_000, 180, 45],
    [400_000, 180, 180],
  ])("from %d m up at %d m/s across, %d degrees round, names the moments the craft comes to", async (altitude, across, degrees) => {
    const start = falling(altitude, across, degrees);
    const path = await pathOf(start, 6_000);
    const down = path.states.findIndex((p) => length(p.pos) < RADIUS);
    expect(down).toBeGreaterThan(0);
    const solved = solveSuicideBurn({
      ...inputsOf(start),
      fall: { path, at: 0 },
    });
    /* The same craft solved again just before the engine must be lit, when the way left is too short for the other bodies to matter. */
    const late = path.states
      .slice(0, down)
      .map((p) => ({ t: p.t, solved: solveSuicideBurn(inputsOf(p)) }))
      .filter((p) => (p.solved.suicideBurnCountdown ?? 0) > 0)
      .at(-1);
    if (!late) throw new Error("no moment to light the engine");
    const { suicideBurnCountdown, timeToImpact, speedAtImpact } = late.solved;
    expect(solved.suicideBurnCountdown).toBeCloseTo(
      late.t + (suicideBurnCountdown ?? 0),
      1,
    );
    expect(solved.timeToImpact).toBeCloseTo(late.t + (timeToImpact ?? 0), 1);
    expect(solved.speedAtImpact).toBeCloseTo(speedAtImpact ?? 0, 1);
  });

  it("puts the ground where the craft's height is read, not where the path would", async () => {
    const start = falling(20_000, 420, 0);
    const path = await pathOf(start, 1_200);
    const lower = { ...inputsOf(start), heightFromTerrain: 19_000 };
    const on = solveSuicideBurn({ ...lower, fall: { path, at: 0 } });
    const alone = solveSuicideBurn(lower);
    expect(on.timeToImpact).toBeCloseTo(alone.timeToImpact ?? 0, 0);
    expect(on.ignitionAltitude).toBeCloseTo(alone.ignitionAltitude ?? 0, -1);
  });

  it("does not reach the ground on a path that ends above it", async () => {
    const start = falling(60_000, 420, 0);
    const path = await pathOf(start, 100);
    const solved = solveSuicideBurn({
      ...inputsOf(start),
      fall: { path, at: 0 },
    });
    expect(solved.timeToImpact).toBeNull();
    expect(solved.suicideBurnCountdown).toBeNull();
  });

  it("flies the fall before a landing burn where every body takes the craft", async () => {
    const base = inOrbit([
      {
        id: "mun",
        kind: "transfer",
        inputs: { to: "Mun", arrivalPeriapsis: value("m", 500_000) },
      },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Mun", periapsis: value("m", 500_000) },
      },
      { id: "down", kind: "land", inputs: { on: "Mun" } },
    ]);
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
    const lit = run.events.find((e) => e.text === "Landing burn at Mun");
    const falling = run.samples.filter(
      (p) =>
        p.body === "Mun" &&
        p.propulsion.currentThrust === 0 &&
        p.t >
          (run.events.find((e) => e.text === "Deorbit burn at Mun")?.t ??
            Number.NaN) &&
        p.t < (lit?.t ?? Number.NaN),
    );
    const [first, last] = [falling[0], falling.at(-1)];
    if (!system || !first || !last) throw new Error("no fall");
    expect(last.t - first.t).toBeGreaterThan(2_000);
    const onGame = ({ state }: typeof first) =>
      system.toGame({ pos: state.position, vel: state.velocity });
    const moon = bodies.place(MUN, UT + first.t);
    const craft = onGame(first);
    const end = bodies.carry(
      { pos: add(craft.pos, moon.pos), vel: add(craft.vel, moon.vel) },
      UT + first.t,
      UT + last.t,
    );
    const there = sub(end.pos, bodies.place(MUN, UT + last.t).pos);
    expect(length(sub(onGame(last).pos, there))).toBeLessThan(100);
    expect(run.outcome).toMatchObject({ kind: "impact", body: "Mun" });
    expect((run.outcome as { speed: number }).speed).toBeLessThan(6);
  }, 120_000);
});
