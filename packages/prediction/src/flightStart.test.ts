import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { add, length, scale as scaleV, sub, type Vec3, ZERO } from "./math";
import { planPilot } from "./pilot/planPilot";
import { type SimulateOptions, simulate } from "./simulate";
import { stateOnCoast } from "./suppliedCoast";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import {
  coast as coastOn,
  keplerCoast,
  keplerPaths,
} from "./testing/keplerPaths";
import { planTransfer } from "./transfer";
import type {
  BurnSeed,
  PlanStep,
  PredictionInput,
  SuppliedCoast,
} from "./types";

const searchCoast = keplerCoast(
  (body) => stockSystem().bodies.find((b) => b.name === body)?.mu ?? 0,
);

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
    paths: keplerPaths,
    aero: stockAero,
    pilot: planPilot(input.body, input.system),
  });

describe("a run from a craft already flying", async () => {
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
    const plan = await planTransfer(
      system,
      "Kerbin",
      { pos: start.position, vel: start.velocity },
      0,
      "Mun",
      20_000,
      600,
      searchCoast,
    );
    expect(plan).toBeDefined();
    if (!plan) return;
    const run = await fly(
      inOrbit([
        {
          id: "node-1",
          kind: "burn",
          inputs: {
            at: value("s", plan.at),
            prograde: value("m/s", plan.dv),
            normal: value("m/s", 0),
            radial: value("m/s", 0),
          },
        },
      ]),
    );
    const burn = run.steps.find((s) => s.stepId === "node-1");
    expect(burn?.covered).toBe(true);
    expect(burn?.reachedAt).toBeGreaterThan(plan.at);
    const labels = run.events.map((e) => e.text);
    expect(labels).toContain("Fixed Δv burn 1");
    expect(labels).toContain("Fixed Δv burn 1 done");
    expect(labels).toContain("Enter Mun SOI");
    /* The burn is centred on the node: lit before it and done after it. */
    const lit = run.events.find((e) => e.text === "Fixed Δv burn 1")?.t ?? 0;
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
        { id: "up", kind: "launch", inputs: { heading: value("°", 90) } },
        {
          id: "orbit",
          kind: "reach-orbit",
          inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
        },
        {
          id: "mun",
          kind: "transfer",
          inputs: { to: "Mun", arrivalPeriapsis: value("m", 20_000) },
        },
      ]),
    );
    expect(run.steps.find((s) => s.stepId === "up")?.covered).toBe(false);
    expect(run.steps.find((s) => s.stepId === "mun")?.covered).toBe(true);
    expect(run.events.map((e) => e.text)).toContain("Enter Mun SOI");
  });

  it("waits a time before the Flight Plan's transfer, and flies it from there", async () => {
    const run = await fly(
      inOrbit([
        {
          id: "hold",
          kind: "wait",
          inputs: { duration: value("s", 3_000) },
        },
        {
          id: "mun",
          kind: "transfer",
          inputs: { to: "Mun", arrivalPeriapsis: value("m", 20_000) },
        },
      ]),
    );
    expect(run.steps.find((s) => s.stepId === "hold")?.reachedAt).toBeCloseTo(
      3_000,
      0,
    );
    const burn = run.events.find((e) => e.text.startsWith("Transfer burn"));
    expect(burn?.t).toBeGreaterThan(3_000);
  });

  it("waits until a game time, counted from the moment the run starts", async () => {
    const run = await fly(
      inOrbit([
        {
          id: "hold",
          kind: "wait",
          inputs: { until: "game time", ut: value("ut", UT + 1_234) },
        },
      ]),
    );
    expect(run.steps.find((s) => s.stepId === "hold")?.reachedAt).toBeCloseTo(
      1_234,
      0,
    );
  });

  it("passes a manual step at its target duration, and the step after it goes on from there", async () => {
    const run = await fly(
      inOrbit([
        {
          id: "check",
          kind: "manual",
          inputs: { label: "Check the antenna", duration: value("s", 2_000) },
        },
        {
          id: "mun",
          kind: "transfer",
          inputs: { to: "Mun", arrivalPeriapsis: value("m", 20_000) },
        },
      ]),
    );
    expect(run.steps.find((s) => s.stepId === "check")?.reachedAt).toBeCloseTo(
      2_000,
      0,
    );
    const burn = run.events.find((e) => e.text.startsWith("Transfer burn"));
    expect(burn?.t).toBeGreaterThan(2_000);
  });

  it("passes a manual step at its game time when it has no duration", async () => {
    const run = await fly(
      inOrbit([
        {
          id: "check",
          kind: "manual",
          inputs: { label: "Check", ut: value("ut", UT + 1_234) },
        },
      ]),
    );
    expect(run.steps.find((s) => s.stepId === "check")?.reachedAt).toBeCloseTo(
      1_234,
      0,
    );
  });

  it("passes a manual step with no target time at once", async () => {
    const run = await fly(
      inOrbit([
        {
          id: "check",
          kind: "manual",
          inputs: { label: "Check" },
        },
      ]),
    );
    expect(run.steps.find((s) => s.stepId === "check")?.reachedAt).toBe(0);
  });

  it("waits until the phase angle to the Mun the plan names", async () => {
    const input = inOrbit([
      {
        id: "phase",
        kind: "wait",
        inputs: { until: "phase angle", to: "Mun", angle: value("°", 110) },
      },
    ]);
    const run = await fly(input);
    const at = run.steps.find((s) => s.stepId === "phase")?.reachedAt;
    expect(at).toBeDefined();
    if (at === undefined) return;
    const system = SolarSystem.of(input) as SolarSystem;
    const mun = system.stateAbout("Mun", at);
    const point = run.track.reduce((best, p) =>
      Math.abs(p.t - at) < Math.abs(best.t - at) ? p : best,
    );
    /* The craft's place from its track, on the run's axes: the meridian has turned with Kerbin since the start. */
    const turn =
      (point.longitude * Math.PI) / 180 +
      (2 * Math.PI * point.t) / (input.body.rotationPeriod as number);
    const craft = [Math.cos(turn), Math.sin(turn), 0];
    const angle =
      (Math.atan2(
        craft[0] * (mun?.pos[1] ?? 0) - craft[1] * (mun?.pos[0] ?? 0),
        craft[0] * (mun?.pos[0] ?? 0) + craft[1] * (mun?.pos[1] ?? 0),
      ) *
        180) /
      Math.PI;
    expect(Math.abs(angle - 110)).toBeLessThan(1.5);
  });

  it("waits until an altitude crossed in the direction the step names", async () => {
    const speed = Math.sqrt(KERBIN_MU / ORBIT_RADIUS);
    /* Started at the periapsis of an orbit that climbs past 150 km and comes back down through it. */
    const through = (direction?: string) => {
      const base = inOrbit([
        {
          id: "cross",
          kind: "wait",
          inputs: direction
            ? { until: "altitude", altitude: value("m", 150_000), direction }
            : { until: "altitude", altitude: value("m", 150_000) },
        },
      ]);
      return fly({
        ...base,
        start: {
          position: [ORBIT_RADIUS, 0, 0],
          velocity: [0, speed * 1.08, 0],
          stage: 1,
        },
      });
    };
    const at = (run: Awaited<ReturnType<typeof through>>) =>
      run.steps.find((s) => s.stepId === "cross")?.reachedAt;
    const either = at(await through());
    const rising = at(await through("rising"));
    const falling = at(await through("falling"));
    expect(rising).toBeDefined();
    expect(rising).toBeCloseTo(either ?? 0, 0);
    expect(falling).toBeGreaterThan((rising ?? 0) + 60);
  });

  it("waits until the ascending node of an inclined orbit, where the craft crosses the equator going north", async () => {
    const tilt = (30 * Math.PI) / 180;
    const base = inOrbit([
      {
        id: "node",
        kind: "wait",
        inputs: { until: "ascending node" },
      },
    ]);
    const speed = Math.sqrt(KERBIN_MU / ORBIT_RADIUS);
    /* Started over the equator going south, so the ascending node is half an orbit on. */
    const input: PredictionInput = {
      ...base,
      start: {
        position: [ORBIT_RADIUS, 0, 0],
        velocity: [0, speed * Math.cos(tilt), -speed * Math.sin(tilt)],
        stage: 1,
      },
    };
    const run = await fly(input);
    const at = run.steps.find((s) => s.stepId === "node")?.reachedAt ?? 0;
    const period = 2 * Math.PI * Math.sqrt(ORBIT_RADIUS ** 3 / KERBIN_MU);
    expect(at).toBeCloseTo(period / 2, -1);
  });

  it("burns a node anchored to apoapsis at the next apoapsis it reaches", async () => {
    const base = inOrbit([
      {
        id: "node-1",
        kind: "burn",
        inputs: {
          moment: "apoapsis",
          prograde: value("m/s", 20),
          normal: value("m/s", 0),
          radial: value("m/s", 0),
        },
      },
    ]);
    /* Started at periapsis, 20 m/s faster than circular, so apoapsis is half an orbit on. */
    const speed = Math.sqrt(KERBIN_MU / ORBIT_RADIUS) + 20;
    const sma = 1 / (2 / ORBIT_RADIUS - speed ** 2 / KERBIN_MU);
    const half = Math.PI * Math.sqrt(sma ** 3 / KERBIN_MU);
    const run = await fly({
      ...base,
      start: {
        position: [ORBIT_RADIUS, 0, 0],
        velocity: [0, speed, 0],
        stage: 1,
      },
    });
    const burn = run.steps.find((s) => s.stepId === "node-1");
    expect(burn?.covered).toBe(true);
    const lit = run.events.find((e) => e.text === "Fixed Δv burn 1")?.t ?? 0;
    expect(lit).toBeLessThan(half);
    expect(lit).toBeGreaterThan(half - 60);
    expect(burn?.reachedAt).toBeGreaterThan(half);
  });

  it("reports the orbit the craft is on as each node's burn begins, before the burn changes it", async () => {
    const prograde = (id: string, moment: string, speed: number) => ({
      id,
      kind: "burn",
      inputs: {
        moment,
        prograde: value("m/s", speed),
        normal: value("m/s", 0),
        radial: value("m/s", 0),
      },
    });
    const base = inOrbit([
      prograde("up", "apoapsis", 20),
      prograde("round", "periapsis", 0),
    ]);
    const speed = Math.sqrt(KERBIN_MU / ORBIT_RADIUS) + 20;
    const sma = 1 / (2 / ORBIT_RADIUS - speed ** 2 / KERBIN_MU);
    const run = await fly({
      ...base,
      start: {
        position: [ORBIT_RADIUS, 0, 0],
        velocity: [0, speed, 0],
        stage: 1,
      },
    });
    const [first, second] = ["up", "round"].map(
      (id) => run.steps.find((s) => s.stepId === id)?.orbitBefore,
    );
    expect(first?.body).toBe("Kerbin");
    expect(first?.orbit.sma).toBeCloseTo(sma, -2);
    expect(first?.orbit.timeToAp).toBeGreaterThan(0);
    expect(first?.orbit.mu).toBe(KERBIN_MU);
    expect(first?.t).toBeLessThan(run.steps[0].reachedAt ?? 0);
    /* The first burn raises the orbit, which the second node then starts on. */
    expect(second?.orbit.sma).toBeGreaterThan((first?.orbit.sma ?? 0) + 5_000);
  });

  it("reports the escape orbit a node comes up on, with the periapsis to capture at or not", async () => {
    const base = inOrbit([
      {
        id: "none",
        kind: "burn",
        inputs: { moment: "apoapsis", prograde: value("m/s", 0) },
      },
    ]);
    const leaving = Math.sqrt((2 * KERBIN_MU) / ORBIT_RADIUS) * 1.1;
    const run = await fly({
      ...base,
      start: {
        position: [ORBIT_RADIUS, 0, 0],
        velocity: [0, leaving, 0],
        stage: 1,
      },
    });
    const none = run.steps.find((s) => s.stepId === "none");
    expect(none?.reachedAt).toBeUndefined();
    expect(none?.orbitBefore?.orbit.ecc).toBeGreaterThan(1);
  });

  it("reports no orbit for a node the flight never comes to", async () => {
    const run = await fly(
      inOrbit([
        {
          id: "never",
          kind: "burn",
          inputs: { moment: "ascending node", prograde: value("m/s", 20) },
        },
        {
          id: "after",
          kind: "burn",
          inputs: { moment: "apoapsis", prograde: value("m/s", 20) },
        },
      ]),
    );
    expect(
      run.steps.find((s) => s.stepId === "after")?.orbitBefore,
    ).toBeUndefined();
  });
});

describe("a run's coasts and the paths a provider supplies for them", async () => {
  /* The conic from `from` under `mu`, sampled every `step` seconds for `span`, as a provider's points. */
  const sampled = (
    from: { pos: Vec3; vel: Vec3 },
    t0: number,
    mu: number,
    span: number,
    step: number,
  ): SuppliedCoast["states"] =>
    Array.from({ length: Math.floor(span / step) + 1 }, (_, k) => {
      const s = coastOn(from, mu, k * step);
      return { t: t0 + k * step, pos: s.pos, vel: s.vel };
    });

  it("reads between a provider's points to within half a metre of the path they sample", async () => {
    const from = {
      pos: [ORBIT_RADIUS, 0, 0] as Vec3,
      vel: [0, Math.sqrt(KERBIN_MU / ORBIT_RADIUS), 0] as Vec3,
    };
    const coast = {
      t: 0,
      body: "Kerbin",
      states: sampled(from, 0, KERBIN_MU, 3_600, 30),
    };
    for (const t of [15, 1_000.5, 2_345.25, 3_585]) {
      const read = stateOnCoast(coast, t);
      const truth = coastOn(from, KERBIN_MU, t);
      expect(read).toBeDefined();
      expect(length(sub(read?.pos ?? ZERO, truth.pos))).toBeLessThan(0.5);
    }
    expect(stateOnCoast(coast, 3_601)).toBeUndefined();
  });

  it("records where each coast began and when it ended", async () => {
    const run = await fly(inOrbit([]));
    expect(run.coasts?.length).toBe(1);
    const [first] = run.coasts ?? [];
    expect(first.t).toBe(0);
    expect(first.body).toBe("Kerbin");
    expect(first.pos).toEqual([ORBIT_RADIUS, 0, 0]);
    expect(first.until).toBeCloseTo(run.outcome.t, 6);
  });

  it("burns a node at its own time, then waits after it, since a plan's steps are flown in order, and a wait for that node ends once its burn is done", async () => {
    const input = inOrbit([]);
    const system = SolarSystem.of(input) as SolarSystem;
    const start = input.start as NonNullable<PredictionInput["start"]>;
    const plan = await planTransfer(
      system,
      "Kerbin",
      { pos: start.position, vel: start.velocity },
      0,
      "Mun",
      20_000,
      600,
      searchCoast,
    );
    if (!plan) throw new Error("no transfer");
    const run = await fly(
      inOrbit([
        {
          id: "node-1",
          kind: "burn",
          inputs: {
            at: value("s", plan.at),
            prograde: value("m/s", plan.dv),
            normal: value("m/s", 0),
            radial: value("m/s", 0),
          },
        },
        {
          id: "long",
          kind: "wait",
          inputs: { duration: value("s", plan.at + 600) },
        },
        {
          id: "after",
          kind: "wait",
          inputs: { until: "maneuver node", node: 1 },
        },
      ]),
    );
    const burned = run.steps.find((s) => s.stepId === "node-1")?.reachedAt;
    const waited = run.steps.find((s) => s.stepId === "long")?.reachedAt;
    const after = run.steps.find((s) => s.stepId === "after")?.reachedAt;
    /* The node burned at its own time, and the long wait after it began once the burn was done. */
    expect(burned).toBeDefined();
    expect(Math.abs((burned ?? 0) - plan.at)).toBeLessThan(120);
    expect(
      Math.abs((waited ?? 0) - (burned ?? 0) - (plan.at + 600)),
    ).toBeLessThan(1);
    expect(after).toBeGreaterThanOrEqual(waited ?? 0);
  });

  it("ends the plan with a note when it waits for a node the craft does not have", async () => {
    const run = await fly(
      inOrbit([
        { id: "w", kind: "wait", inputs: { until: "maneuver node", node: 2 } },
      ]),
    );
    expect(run.events.map((e) => e.text)).toContain("No maneuver node 2");
  });
});

describe("a run's burns in vacuum and the paths a provider flies for them", async () => {
  /* The 100 km orbit with a 300 m/s prograde node ten minutes on. */
  const withNode = () =>
    inOrbit([
      {
        id: "node-1",
        kind: "burn",
        inputs: {
          at: value("s", 600),
          prograde: value("m/s", 300),
          normal: value("m/s", 0),
          radial: value("m/s", 0),
        },
      },
    ]);

  /* Flies a burn's windows by fourth-order Runge-Kutta under Kerbin's pull, a point every second, as a provider would. */
  const flown = (seed: BurnSeed): SuppliedCoast["states"] => {
    const states: { t: number; pos: Vec3; vel: Vec3 }[] = [];
    let pos = seed.pos;
    let vel = seed.vel;
    let t = seed.t;
    const accel = (p: Vec3, at: number): Vec3 => {
      const w =
        [...seed.windows].reverse().find((x) => x.t <= at + 1e-9) ??
        seed.windows[0];
      const m = w.mass - w.massFlow * (at - w.t);
      const r = Math.hypot(...p);
      return [
        (-KERBIN_MU * p[0]) / r ** 3 + w.force[0] / m,
        (-KERBIN_MU * p[1]) / r ** 3 + w.force[1] / m,
        (-KERBIN_MU * p[2]) / r ** 3 + w.force[2] / m,
      ];
    };
    const step = (h: number) => {
      const k1v = accel(pos, t);
      const k1p = vel;
      const p2 = add(pos, scaleV(k1p, h / 2));
      const v2 = add(vel, scaleV(k1v, h / 2));
      const k2v = accel(p2, t + h / 2);
      const p3 = add(pos, scaleV(v2, h / 2));
      const v3 = add(vel, scaleV(k2v, h / 2));
      const k3v = accel(p3, t + h / 2);
      const p4 = add(pos, scaleV(v3, h));
      const v4 = add(vel, scaleV(k3v, h));
      const k4v = accel(p4, t + h);
      pos = add(
        pos,
        scaleV(add(add(k1p, scaleV(v2, 2)), add(scaleV(v3, 2), v4)), h / 6),
      );
      vel = add(
        vel,
        scaleV(add(add(k1v, scaleV(k2v, 2)), add(scaleV(k3v, 2), k4v)), h / 6),
      );
      t += h;
    };
    states.push({ t, pos, vel });
    while (t < seed.until - 1e-9) {
      for (let k = 0; k < 50 && t < seed.until - 1e-9; k++)
        step(Math.min(0.02, seed.until - t));
      states.push({ t, pos, vel });
    }
    return states;
  };

  it("lights a constant-thrust burn at its own time and holds full thrust and its direction to the end", async () => {
    const run = await fly(
      inOrbit([
        {
          id: "plan-burn",
          kind: "burn",
          inputs: {
            at: value("s", 600),
            prograde: value("m/s", 300),
            normal: value("m/s", 0),
            radial: value("m/s", 0),
            constant: 1,
            fixed: 1,
          },
        },
      ]),
    );
    const lit = run.events.find((e) => e.text === "Fixed Δv burn 1")?.t ?? 0;
    expect(lit).toBeGreaterThanOrEqual(600);
    expect(lit).toBeLessThan(602);
    const [burn] = run.burns ?? [];
    const first = burn.windows[0].force;
    for (const w of burn.windows.slice(0, -1)) {
      expect(Math.hypot(...w.force)).toBeCloseTo(Math.hypot(...first), 3);
      const cos =
        (w.force[0] * first[0] +
          w.force[1] * first[1] +
          w.force[2] * first[2]) /
        (Math.hypot(...w.force) * Math.hypot(...first));
      expect(cos).toBeGreaterThan(1 - 1e-9);
    }
  });

  it("records a burn's start and its windows, a couple of seconds each, with the mass falling", async () => {
    const run = await fly(withNode());
    const [burn] = run.burns ?? [];
    expect(burn).toBeDefined();
    expect(burn.body).toBe("Kerbin");
    expect(burn.windows.length).toBeGreaterThan(3);
    for (const [i, w] of burn.windows.entries()) {
      expect(Math.hypot(...w.force)).toBeGreaterThan(1);
      if (i > 0) {
        expect(w.t - burn.windows[i - 1].t).toBeCloseTo(2, 1);
        expect(w.mass).toBeLessThan(burn.windows[i - 1].mass);
      }
    }
    expect(burn.until).toBeGreaterThan(burn.windows.at(-1)?.t ?? 0);
  });

  it("gives each window the mass flow the craft burned across it, every step of it counted", async () => {
    const run = await fly(withNode());
    const [burn] = run.burns ?? [];
    const pairs = burn.windows.slice(0, -1).map((w, i) => {
      const next = burn.windows[i + 1];
      return { w, burned: (w.mass - next.mass) / (next.t - w.t) };
    });
    expect(pairs.length).toBeGreaterThan(3);
    for (const { w, burned } of pairs)
      expect(Math.abs(w.massFlow / burned - 1)).toBeLessThan(1e-6);
  });
});
