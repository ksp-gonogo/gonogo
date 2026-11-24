import { stockAero } from "./aero/stock";
import { coast, SolarSystem } from "./conic";
import { add, cross, length, normalize, scale, sub, type Vec3 } from "./math";
import { planPilot } from "./pilot/planPilot";
import { predict } from "./predict";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { arrivalMisses, planPlaneCorrection, planTransfer } from "./transfer";
import type { PlanStep, PredictionInput } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const MUN_MU = 65_138_397_520.78069;
const MUN_RADIUS = 200_000;
const MUN_SMA = 12_000_000;
const MUN_SOI = 2_429_559.1165647474;
const KERBIN_DAY = 21_549.425183089825;
const MUN_PERIOD = 2 * Math.PI * Math.sqrt(MUN_SMA ** 3 / KERBIN_MU);
/** The game time the editor fixture was read at, which the renders use too. */
const UT = 77_560;

/* Kerbin's prime meridian lies 90° east of the reference direction at UT 0 and turns once a sidereal day; the run's +X is that meridian at the pad. */
const frameAngle = (ut: number) =>
  ((90 + (360 * ut) / KERBIN_DAY) * Math.PI) / 180;
/** The Mun about Kerbin on the run's axes, from its circular orbit alone. */
function munAt(ut: number): { pos: Vec3; vel: Vec3 } {
  const angle =
    1.70000004768372 + ((2 * Math.PI) / MUN_PERIOD) * ut - frameAngle(UT);
  const speed = Math.sqrt(KERBIN_MU / MUN_SMA);
  return {
    pos: [MUN_SMA * Math.cos(angle), MUN_SMA * Math.sin(angle), 0],
    vel: [-speed * Math.sin(angle), speed * Math.cos(angle), 0],
  };
}

/** A fixed-step fourth-order Runge-Kutta step of a craft under one point mass at the origin. */
function rk4(pos: Vec3, vel: Vec3, mu: number, h: number): [Vec3, Vec3] {
  const acc = (p: Vec3): Vec3 => scale(p, -mu / length(p) ** 3);
  const k1v = acc(pos);
  const k1p = vel;
  const k2v = acc(add(pos, scale(k1p, h / 2)));
  const k2p = add(vel, scale(k1v, h / 2));
  const k3v = acc(add(pos, scale(k2p, h / 2)));
  const k3p = add(vel, scale(k2v, h / 2));
  const k4v = acc(add(pos, scale(k3p, h)));
  const k4p = add(vel, scale(k3v, h));
  return [
    add(
      pos,
      scale(add(add(k1p, scale(k2p, 2)), add(scale(k3p, 2), k4p)), h / 6),
    ),
    add(
      vel,
      scale(add(add(k1v, scale(k2v, 2)), add(scale(k3v, 2), k4v)), h / 6),
    ),
  ];
}

const R1 = 680_000;
const V1 = Math.sqrt(KERBIN_MU / R1);
/** An analytic Hohmann transfer from an 80 km circle about Kerbin out to the Mun's orbit. */
const HOHMANN = {
  dv: V1 * (Math.sqrt((2 * MUN_SMA) / (R1 + MUN_SMA)) - 1),
  halfPeriod: Math.PI * Math.sqrt(((R1 + MUN_SMA) / 2) ** 3 / KERBIN_MU),
};

const steps = {
  launch: {
    id: "up",
    kind: "launch",
    inputs: { heading: 90, clearAltitude: 10_000 },
  },
  orbit: {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: 80_000 },
  },
  transfer: {
    id: "mun",
    kind: "transfer",
    inputs: { to: "Mun", arrivalPeriapsis: 15_000 },
  },
  capture: {
    id: "capture",
    kind: "reach-orbit",
    inputs: { body: "Mun", periapsis: 10_000 },
  },
  land: { id: "land", kind: "land", inputs: { on: "Mun" } },
} satisfies Record<string, PlanStep>;

const toMun = (...more: PlanStep[]): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(UT),
  plan: { steps: [steps.launch, steps.orbit, steps.transfer, ...more] },
});

describe("a transfer from an 80 km circle about Kerbin to the Mun", () => {
  const system = new SolarSystem("Kerbin", stockSystem(UT).bodies, UT);
  const plan = planTransfer(
    system,
    "Kerbin",
    { pos: [R1, 0, 0], vel: [0, V1, 0] },
    0,
    "Mun",
    15_000,
    100,
  );

  it("is the Hohmann transfer's burn, to within a hundredth of a metre a second", () => {
    expect(HOHMANN.dv).toBeCloseTo(856.36, 2);
    expect(plan).toBeDefined();
    expect(Math.abs((plan?.dv ?? 0) - HOHMANN.dv)).toBeLessThan(0.01);
    expect(plan?.apoapsis).toBeCloseTo(MUN_SMA, 0);
    expect(Math.abs((plan?.arrivalPeriapsis ?? 0) - 15_000)).toBeLessThan(50);
  });

  it("reaches the Mun's distance a Hohmann half-orbit after the burn, to within a second", () => {
    if (!plan) throw new Error("no plan");
    let pos: Vec3 = [
      R1 * Math.cos((V1 / R1) * plan.at),
      R1 * Math.sin((V1 / R1) * plan.at),
      0,
    ];
    const along: Vec3 = [
      -Math.sin((V1 / R1) * plan.at),
      Math.cos((V1 / R1) * plan.at),
      0,
    ];
    let vel = scale(along, V1 + plan.dv);
    let t = plan.at;
    /* Out to the apoapsis with no Mun at all, where the craft stops climbing. */
    for (;;) {
      const [p, v] = rk4(pos, vel, KERBIN_MU, 1);
      if (length(p) < length(pos)) break;
      pos = p;
      vel = v;
      t += 1;
    }
    expect(Math.abs(t - plan.at - HOHMANN.halfPeriod)).toBeLessThan(1);
    expect(Math.abs(length(pos) - MUN_SMA)).toBeLessThan(1_000);
  });

  it("passes the Mun at the periapsis it plans, when flown by an integrator that knows no conics", () => {
    if (!plan) throw new Error("no plan");
    const angle = (V1 / R1) * plan.at;
    let pos: Vec3 = [R1 * Math.cos(angle), R1 * Math.sin(angle), 0];
    let vel: Vec3 = scale([-Math.sin(angle), Math.cos(angle), 0], V1 + plan.dv);
    let t = plan.at;
    /* About Kerbin until inside the Mun's sphere of influence, then about the Mun alone, as patched conics are. */
    while (length(sub(pos, munAt(UT + t).pos)) > MUN_SOI) {
      [pos, vel] = rk4(pos, vel, KERBIN_MU, 0.5);
      t += 0.5;
    }
    const mun = munAt(UT + t);
    pos = sub(pos, mun.pos);
    vel = sub(vel, mun.vel);
    let closest = length(pos);
    for (;;) {
      const [p, v] = rk4(pos, vel, MUN_MU, 0.05);
      if (length(p) > closest) break;
      closest = length(p);
      pos = p;
      vel = v;
      t += 0.05;
    }
    expect(Math.abs(closest - MUN_RADIUS - plan.arrivalPeriapsis)).toBeLessThan(
      5,
    );
    expect(Math.abs(t - plan.arrivalAt)).toBeLessThan(0.1);
  });
});

describe("a flight of a plan with a transfer to the Mun", () => {
  it("flies the burn with the craft's own engine, and arrives at the periapsis the plan asks for to within 100 m", async () => {
    const input = toMun();
    const run = await simulate(input, {
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
    });
    expect(
      run.steps.map((s) => [s.stepId, s.covered, s.reachedAt !== undefined]),
    ).toEqual([
      ["up", true, true],
      ["orbit", true, true],
      ["mun", true, true],
    ]);
    expect(run.arrival?.body).toBe("Mun");
    expect(Math.abs((run.arrival?.periapsis ?? 0) - 15_000)).toBeLessThan(100);
    /* The run ends at that periapsis, having flown past it on a path that does not close. */
    expect(run.outcome).toMatchObject({
      kind: "orbit",
      body: "Mun",
      apoapsis: Number.POSITIVE_INFINITY,
    });
    expect(run.outcome.t).toBeCloseTo(run.arrival?.t ?? 0, 0);

    const texts = run.events.map((e) => e.text);
    expect(texts).toEqual(
      expect.arrayContaining([
        "Transfer burn to Mun",
        "Engines cut on the transfer",
        "Enter Mun SOI",
        "Mun periapsis",
      ]),
    );
    expect(run.events.find((e) => e.text === "Mun periapsis")?.height).toBe(
      run.arrival?.periapsis,
    );
    const burn = run.events.find((e) => e.text === "Transfer burn to Mun");
    const cut = run.events.find(
      (e) => e.text === "Engines cut on the transfer",
    );
    const before = [...run.samples]
      .reverse()
      .find((s) => s.t <= (burn?.t ?? 0));
    const after = run.samples.find((s) => s.t >= (cut?.t ?? 0) + 1);
    /* What the burn spent, by the stage's own Δv, against the Hohmann figure: the parking orbit is not quite the circle the figure is for. */
    const spent =
      (before?.dv.summary.totalDvVac ?? 0) -
      (after?.dv.summary.totalDvVac ?? 0);
    expect(Math.abs(spent - HOHMANN.dv) / HOHMANN.dv).toBeLessThan(0.01);
  }, 30_000);

  it("carries the frames across the sphere of influence into the Mun's", async () => {
    const input = toMun();
    const run = await simulate(input, {
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
    });
    const enter = run.events.find((e) => e.text === "Enter Mun SOI");
    const last = [...run.samples].reverse().find((s) => s.body === "Kerbin");
    const first = run.samples.find((s) => s.body === "Mun");
    expect(first?.t).toBeCloseTo(enter?.t ?? 0, 6);
    expect(first?.orbit.mu).toBe(MUN_MU);
    expect(last?.orbit.mu).toBe(KERBIN_MU);
    /* Entering, the craft is the sphere's radius from the Mun's centre. */
    expect(
      Math.abs((first?.flight.altitudeAsl ?? 0) + MUN_RADIUS - MUN_SOI),
    ).toBeLessThan(2_000);
    expect(
      run.samples.every((s, i) => i === 0 || s.t > run.samples[i - 1].t),
    ).toBe(true);
    /* No more than a minute between two samples of the coast. */
    expect(
      Math.max(...run.samples.slice(1).map((s, i) => s.t - run.samples[i].t)),
    ).toBeLessThanOrEqual(60 + 1e-6);
    expect(run.track.filter((p) => p.body === "Mun").length).toBeGreaterThan(
      10,
    );
    expect(
      run.track.filter((p) => p.body === undefined).at(-1)?.t,
    ).toBeLessThan(enter?.t ?? 0);
  }, 30_000);

  it("captures into an orbit of the Mun and lands on it, where the plan has those next", async () => {
    const input = toMun(steps.capture, steps.land);
    const run = await simulate(input, {
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
    });
    expect(run.steps.every((s) => s.covered && s.reachedAt !== undefined)).toBe(
      true,
    );
    expect(run.outcome).toMatchObject({ kind: "impact", body: "Mun" });
    if (run.outcome.kind !== "impact") return;
    expect(run.outcome.speed).toBeLessThan(6);
    const captured = run.samples.find(
      (s) => s.t >= (run.steps[3].reachedAt ?? 0),
    );
    expect(captured?.orbit.ecc).toBeLessThan(0.1);
  }, 30_000);

  it("leaves a transfer to a body that does not orbit the launch body, or one with no bodies given, unflown", async () => {
    const input = toMun();
    const duna = {
      ...input,
      plan: {
        steps: [
          steps.launch,
          steps.orbit,
          { ...steps.transfer, inputs: { to: "Duna" } },
        ],
      },
    };
    for (const pilot of [
      planPilot(input.body),
      planPilot(duna.body, duna.system),
    ]) {
      const run = pilot.begin(duna.plan.steps);
      expect(run.covers.has("mun")).toBe(false);
    }
  });

  it("spreads the arrival periapsis across the drawn runs, by a hand's slack and no more", async () => {
    const prediction = await predict(toMun(), { batches: 1 });
    const drawn = (prediction?.runs ?? []).filter((r) => r.weight > 0);
    expect(drawn).toHaveLength(8);
    const periapses = drawn.map((r) => r.arrival?.periapsis ?? Number.NaN);
    expect(periapses.every(Number.isFinite)).toBe(true);
    expect(Math.max(...periapses) - Math.min(...periapses)).toBeGreaterThan(
      200,
    );
    /* A correction trimmed at a low throttle leaves a late hand on the cut little to overshoot by. */
    expect(periapses.every((p) => Math.abs(p - 15_000) < 2_000)).toBe(true);
    expect(prediction?.feasibility.find((f) => f.stepId === "mun")).toEqual({
      stepId: "mun",
      of: 8,
      met: 8,
    });
  }, 60_000);
});

describe("circularising after a lofted climb", () => {
  it("holds the burn on the horizon, so the apoapsis stays near the one the plan asks for", async () => {
    const input: PredictionInput = {
      ...munCraft(),
      plan: { steps: [steps.launch, steps.orbit] },
    };
    /* A nose held 2° high lofts the climb, so circularising begins well short of the apoapsis with most of the speed still to gain. */
    const run = await simulate(input, {
      aero: stockAero,
      pilot: planPilot(input.body),
      conditions: { aero: 0.93 },
      hand: {
        pitchError: 2,
        headingError: 0,
        throttleDelay: 0.36,
        stageDelay: 0,
      },
    });
    expect(run.outcome.kind).toBe("orbit");
    if (run.outcome.kind !== "orbit") return;
    expect(run.outcome.periapsis).toBeGreaterThan(76_000);
    /* Held on prograde instead, the same draws drove the apoapsis to about 2,970 km. */
    expect(run.outcome.apoapsis).toBeLessThan(200_000);
  }, 30_000);
});

describe("a transfer from a parking orbit tilted out of the Mun's plane", () => {
  it("times the burn on the path's aim within the plane, and a burn across the orbit brings the arrival into it", () => {
    const system = new SolarSystem("Kerbin", stockSystem(UT).bodies, UT);
    const tilt = (3 * Math.PI) / 180;
    const state = {
      pos: [R1, 0, 0] as Vec3,
      vel: [0, V1 * Math.cos(tilt), V1 * Math.sin(tilt)] as Vec3,
    };
    const plan = planTransfer(system, "Kerbin", state, 0, "Mun", 15_000, 100);
    expect(plan).toBeDefined();
    if (!plan) return;
    /* The quick way across, as from a level orbit: the Mun is met inside six hours rather than on a slower path. */
    expect(plan.arrivalAt - plan.at).toBeLessThan(6 * 3_600);
    const angle = (V1 / R1) * plan.at;
    const at = (v: Vec3): Vec3 => [
      v[0] * Math.cos(angle) - v[1] * Math.sin(angle),
      v[0] * Math.sin(angle) + v[1] * Math.cos(angle),
      v[2],
    ];
    const burned = {
      pos: at([R1, 0, 0]),
      vel: at(scale(normalize(state.vel), V1 + plan.dv) as Vec3),
    };
    /* Carried halfway to the Mun, where the burn across the orbit is made. */
    const halfway = plan.at + (plan.arrivalAt - plan.at) / 2;
    const mid = coast(burned, KERBIN_MU, halfway - plan.at);
    const within = 2 * (plan.arrivalAt - plan.at);
    const miss = (s: { pos: Vec3; vel: Vec3 }) =>
      arrivalMisses(system, "Kerbin", s, halfway, "Mun", 15_000, within);
    /* Tilted 3°, the path aims tens of kilometres out of the Mun's plane. */
    expect(Math.abs(miss(mid)?.out ?? 0)).toBeGreaterThan(10_000);
    const fix = planPlaneCorrection(
      system,
      "Kerbin",
      mid,
      halfway,
      "Mun",
      15_000,
      within,
    );
    expect(fix).toBeDefined();
    if (!fix) return;
    /* Made halfway across, where the craft is slow and the Mun still well ahead, the plane change is a few m/s. */
    expect(Math.hypot(fix.along, fix.normal)).toBeLessThan(60);
    const along = normalize(mid.vel);
    const across = normalize(cross(mid.pos, mid.vel));
    const after = miss({
      pos: mid.pos,
      vel: add(
        mid.vel,
        add(scale(along, fix.along), scale(across, fix.normal)),
      ),
    });
    expect(Math.abs(after?.across ?? Number.NaN)).toBeLessThan(100);
    expect(Math.abs(after?.out ?? Number.NaN)).toBeLessThan(1_000);
  });

  it("arrives at the periapsis the plan asks for, on the quick way across, after a launch 2° off its heading", async () => {
    const input = toMun();
    const level = await simulate(input, {
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
    });
    const tilted = await simulate(input, {
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
      hand: { pitchError: 0, headingError: 2, throttleDelay: 0, stageDelay: 0 },
    });
    expect(tilted.events.map((e) => e.text)).toContain(
      "Plane correction burn to Mun",
    );
    expect(Math.abs((tilted.arrival?.periapsis ?? 0) - 15_000)).toBeLessThan(
      1_000,
    );
    const soi = (r: typeof level) =>
      r.events.find((e) => e.text === "Enter Mun SOI")?.t ?? Number.NaN;
    /* Held to the in-plane aim, the tilted flight meets the Mun within ten minutes of the level one, not over an hour later. */
    expect(Math.abs(soi(tilted) - soi(level))).toBeLessThan(600);
  }, 60_000);
});
