import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem, type State } from "./conic";
import { loadEphemeris } from "./ephemeris";
import type { PathSource } from "./flightPaths";
import { orbitOf } from "./orbit";
import { withActionGroupSteps } from "./pilot/actionGroupSteps";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { inOrbit, ORBIT_RADIUS } from "./test/inOrbit";
import { PullingBodies } from "./test/pullingBodies";
import { keplerSource } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const UT = 77_560;
const KERBIN = 1;
const KERBIN_MU = 3_531_600_000_000;
/** The radius of an apoapsis 46,400 km up, far enough out for the Mun to move it by hours. */
const HIGH = 47_000_000;
/** Seconds a stated time may be from the moment the craft turns. */
const TOLERANCE = 5;
/** The same for the periapsis four days after that, by when paths stepped differently have drifted apart. */
const TOLERANCE_LOW = 60;

const wait: PlanStep = {
  id: "wait",
  kind: "wait",
  inputs: { until: "apoapsis" },
};
const burn: PlanStep = {
  id: "burn",
  kind: "burn",
  inputs: {
    moment: "periapsis",
    prograde: value("m/s", 20),
    normal: value("m/s", 0),
    radial: value("m/s", 0),
  },
};
const fireBefore = (seconds: number): PlanStep => ({
  id: "fire",
  kind: "action-group",
  inputs: {
    group: 1,
    label: "",
    armed: "yes",
    when: "threshold",
    reading: "vessel.orbit.timeToAp",
    op: "<=",
    limit: value("s", seconds),
    sustain: value("s", 0),
  },
});

/** A craft at the periapsis of an orbit out to `HIGH`, with `steps` to fly. */
function onHighOrbit(steps: PlanStep[]): PredictionInput {
  return {
    ...inOrbit(steps),
    start: {
      position: [ORBIT_RADIUS, 0, 0],
      velocity: [
        0,
        Math.sqrt(KERBIN_MU * (2 / ORBIT_RADIUS - 2 / (ORBIT_RADIUS + HIGH))),
        0,
      ],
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
  return {
    system: SolarSystem.of(input) as SolarSystem,
    run: await simulate(input, {
      aero: stockAero,
      pilot: withActionGroupSteps(planPilot(input.body, input.system)),
      paths: source,
    }),
  };
}

describe("the times to the next apsides where every body pulls on the craft", () => {
  let bodies: PullingBodies;
  beforeAll(async () => {
    bodies = await PullingBodies.from(UT);
  });
  /** The run time a craft climbing from `state` at run time `t` stops climbing. */
  const topAfter = (system: SolarSystem, state: State, t: number) =>
    bodies.furthest(KERBIN, system.toGame(state), UT + t).ut - UT;

  it("states them on each moment of a coast as the moments the craft turns", async () => {
    const { run, system } = await fly(onHighOrbit([wait]), bodies);
    const [first] = run.samples;
    const top = topAfter(
      system,
      { pos: first.state.position, vel: first.state.velocity },
      first.t,
    );
    const coasting = run.samples.filter((s) => s.t > 1 && s.t < top - 60);
    expect(coasting.length).toBeGreaterThan(20);
    const off = coasting.map((s) =>
      Math.abs(s.t + (s.orbit.timeToAp ?? 0) - top),
    );
    expect(Math.max(...off)).toBeLessThan(TOLERANCE);
    const onGame = system.toGame({
      pos: first.state.position,
      vel: first.state.velocity,
    });
    const falling = UT + top + 60;
    const low =
      bodies.closest(
        KERBIN,
        bodies.carry(onGame, UT + first.t, falling),
        falling,
      ).ut - UT;
    const lows = coasting.map((s) =>
      Math.abs(s.t + (s.orbit.timeToPe ?? 0) - low),
    );
    expect(Math.max(...lows)).toBeLessThan(TOLERANCE_LOW);
  });

  it("states them on the orbit a burn starts from", async () => {
    const { run, system } = await fly(onHighOrbit([burn]), bodies);
    const before = run.steps.find((s) => s.stepId === "burn")?.orbitBefore;
    const at = run.samples.filter((s) => s.t <= (before?.t ?? 0)).at(-1);
    if (!before || !at) throw new Error("no burn");
    const past = bodies.closest(
      KERBIN,
      system.toGame({ pos: at.state.position, vel: at.state.velocity }),
      UT + at.t,
    );
    const top =
      bodies.furthest(
        KERBIN,
        bodies.carry(
          system.toGame({ pos: at.state.position, vel: at.state.velocity }),
          UT + at.t,
          past.ut + 60,
        ),
        past.ut + 60,
      ).ut - UT;
    expect(
      Math.abs(before.t + (before.orbit.timeToAp ?? 0) - top),
    ).toBeLessThan(TOLERANCE);
  });

  it("fires an Action group waiting on the time to apoapsis that long before the craft turns", async () => {
    const { run, system } = await fly(
      onHighOrbit([fireBefore(600), wait]),
      bodies,
    );
    const [first] = run.samples;
    const top = topAfter(
      system,
      { pos: first.state.position, vel: first.state.velocity },
      first.t,
    );
    const fired = run.events.find((e) => e.text === "Action group 1")?.t ?? 0;
    expect(Math.abs(top - 600 - fired)).toBeLessThan(60);
  });

  it("states the orbit's own times where the path is that orbit", async () => {
    const atTop = {
      ...burn,
      inputs: { ...burn.inputs, moment: "apoapsis" as const },
    };
    const low = { ...wait, inputs: { until: "periapsis" as const } };
    const { run } = await fly(onHighOrbit([atTop, low]), keplerSource);
    const burnt = run.steps.find((s) => s.stepId === "burn")?.reachedAt;
    if (burnt === undefined) throw new Error("no burn");
    expect(run.samples.filter((s) => s.t > burnt).length).toBeGreaterThan(20);
    for (const { t, state, orbit } of run.samples) {
      const own = orbitOf(
        state.position,
        state.velocity,
        KERBIN_MU,
        600_000,
        t,
      );
      expect(orbit.timeToAp).toBe(own.timeToApoapsis);
      expect(orbit.timeToPe).toBe(own.timeToPeriapsis);
    }
  });
});
