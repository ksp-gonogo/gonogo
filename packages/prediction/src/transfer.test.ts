import { readFileSync } from "node:fs";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { velocityAfterBurn } from "./bodyTransfer";
import { SolarSystem } from "./conic";
import { add, cross, length, normalize, scale, sub, type Vec3 } from "./math";
import { planPilot } from "./pilot/planPilot";
import { flyRun, predict } from "./predict";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { inOrbit } from "./test/inOrbit";
import { stockSystem } from "./test/system";
import {
  coast,
  conicPlaces,
  keplerCoast,
  keplerPaths,
} from "./testing/keplerPaths";
import {
  arrivalMiss,
  arrivalMisses,
  type CoastReader,
  planCorrection,
  planPlaneCorrection,
  planTransfer,
} from "./transfer";
import type { PlanStep, PredictionInput } from "./types";

const searchCoast = keplerCoast(
  (body) => stockSystem().bodies.find((b) => b.name === body)?.mu ?? 0,
);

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
    inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
  },
  orbit: {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
  },
  transfer: {
    id: "mun",
    kind: "transfer",
    inputs: { to: "Mun", arrivalPeriapsis: value("m", 15_000) },
  },
  capture: {
    id: "capture",
    kind: "reach-orbit",
    inputs: { body: "Mun", periapsis: value("m", 10_000) },
  },
  land: { id: "land", kind: "land", inputs: { on: "Mun" } },
} satisfies Record<string, PlanStep>;

const toMun = (...more: PlanStep[]): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(UT),
  plan: { steps: [steps.launch, steps.orbit, steps.transfer, ...more] },
});

describe("a transfer from an 80 km circle about Kerbin to the Mun", async () => {
  const system = new SolarSystem(
    "Kerbin",
    stockSystem(UT).bodies,
    UT,
    stockSystem(UT).ephemeris,
  );
  const plan = await planTransfer(
    system,
    "Kerbin",
    { pos: [R1, 0, 0], vel: [0, V1, 0] },
    0,
    "Mun",
    15_000,
    100,
    searchCoast,
  );

  it("closes on a correction by asking the tries of three halvings together, and finds the burn it finds a try at a time", async () => {
    if (!plan) throw new Error("no plan");
    const angle = (V1 / R1) * plan.at;
    /* The craft just after the plan's burn, flown 2 m/s long, which the search steps past and then closes on. */
    const short = {
      pos: [R1 * Math.cos(angle), R1 * Math.sin(angle), 0] as Vec3,
      vel: add(
        scale([-Math.sin(angle), Math.cos(angle), 0], V1 + 2),
        plan.burn,
      ),
    };
    const within = 2 * (plan.arrivalAt - plan.at);
    /* How many coasts were asked for between two waits, wait by wait. */
    const corrected = async (coastOf: CoastReader) => {
      const together: number[] = [];
      let open = false;
      const counted: CoastReader = (...ask) => {
        if (!open) {
          open = true;
          together.push(0);
          queueMicrotask(() => {
            open = false;
          });
        }
        together[together.length - 1] += 1;
        return coastOf(...ask);
      };
      const found = await planCorrection(
        system,
        "Kerbin",
        short,
        plan.at,
        "Mun",
        15_000,
        within,
        counted,
        1e-6,
      );
      return { found, together };
    };
    /* A reader that answers one coast at a time, in the order asked, and only a turn after the one before. */
    let last: Promise<unknown> = Promise.resolve();
    const tryAtATime: CoastReader = (...ask) => {
      const mine = last
        .then(() => new Promise((turn) => setTimeout(turn, 0)))
        .then(() => searchCoast(...ask));
      last = mine;
      return mine;
    };
    const quick = await corrected(searchCoast);
    const slow = await corrected(tryAtATime);
    expect(quick.found).toBeDefined();
    expect(Math.abs(quick.found?.dv ?? 0)).toBeGreaterThan(0.01);
    expect(quick.found).toEqual(slow.found);
    expect(Math.max(...quick.together)).toBe(7);
    /* Twenty halvings reach a millionth of the first miss, so the search waits far fewer times than that. */
    expect(quick.together.filter((n) => n === 7).length).toBeGreaterThan(3);
  });

  /* The craft on its circle at the burn, with the plan's burn added. */
  const afterBurn = (at: number, burn: Vec3): { pos: Vec3; vel: Vec3 } => {
    const angle = (V1 / R1) * at;
    return {
      pos: [R1 * Math.cos(angle), R1 * Math.sin(angle), 0],
      vel: add(scale([-Math.sin(angle), Math.cos(angle), 0], V1), burn),
    };
  };

  it("costs within 1 % of the Hohmann transfer's burn and plans the periapsis asked for", async () => {
    expect(HOHMANN.dv).toBeCloseTo(856.36, 2);
    expect(plan).toBeDefined();
    expect(Math.abs((plan?.dv ?? 0) - HOHMANN.dv) / HOHMANN.dv).toBeLessThan(
      0.01,
    );
    expect(length(plan?.burn ?? [0, 0, 0])).toBeCloseTo(plan?.dv ?? 0, 6);
    expect(Math.abs((plan?.arrivalPeriapsis ?? 0) - 15_000)).toBeLessThan(50);
  });

  it("gives its burn as a manoeuvre node holds it, along the craft's path, normal and away from Kerbin", async () => {
    if (!plan) throw new Error("no plan");
    const angle = (V1 / R1) * plan.at;
    const craft = {
      position: [R1 * Math.cos(angle), R1 * Math.sin(angle), 0] as Vec3,
      velocity: scale([-Math.sin(angle), Math.cos(angle), 0], V1),
    };
    const after = velocityAfterBurn(craft, plan);
    expect(length(sub(sub(after, craft.velocity), plan.burn))).toBeLessThan(
      1e-6,
    );
    expect(plan.prograde).toBeCloseTo(plan.dv, 0);
  });

  it("climbs to the apoapsis it plans, when its burn is flown with no Mun at all", async () => {
    if (!plan) throw new Error("no plan");
    let { pos, vel } = afterBurn(plan.at, plan.burn);
    for (;;) {
      const [p, v] = rk4(pos, vel, KERBIN_MU, 1);
      if (length(p) < length(pos)) break;
      pos = p;
      vel = v;
    }
    expect(Math.abs(length(pos) - plan.apoapsis)).toBeLessThan(1_000);
  });

  it("passes the Mun at the periapsis it plans, when flown by an integrator that knows no conics", async () => {
    if (!plan) throw new Error("no plan");
    let { pos, vel } = afterBurn(plan.at, plan.burn);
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

describe("a flight of a plan with a transfer to the Mun", async () => {
  it("flies the burn with the craft's own engine, and arrives at the periapsis the plan asks for to within 100 m", async () => {
    const input = toMun();
    const run = await simulate(input, {
      paths: keplerPaths,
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

    /* The burn the run planned for the step, centred between the burn's start and its cut, as a node is. */
    const planned = run.transferBurn;
    expect(planned?.step).toBe("mun");
    expect(
      Math.abs((planned?.prograde ?? 0) - HOHMANN.dv) / HOHMANN.dv,
    ).toBeLessThan(0.01);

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
    expect(planned?.t).toBeGreaterThan(burn?.t ?? 0);
    expect(planned?.t).toBeLessThan(cut?.t ?? 0);
    const before = [...run.samples]
      .reverse()
      .find((s) => s.t <= (burn?.t ?? 0));
    const after = run.samples.find((s) => s.t >= (cut?.t ?? 0) + 1);
    /* What the burn spent, by the stage's own Δv, against the Hohmann figure: the parking orbit is not quite the circle the figure is for. */
    const spent =
      (before?.dv.summary.totalDvVac ?? 0) -
      (after?.dv.summary.totalDvVac ?? 0);
    expect(Math.abs(spent - HOHMANN.dv) / HOHMANN.dv).toBeLessThan(0.01);
  });

  it("carries the frames across the sphere of influence into the Mun's", async () => {
    const input = toMun();
    const run = await simulate(input, {
      paths: keplerPaths,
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
  });

  it("captures into an orbit of the Mun and lands on it, where the plan has those next", async () => {
    const input = toMun(steps.capture, steps.land);
    const run = await simulate(input, {
      paths: keplerPaths,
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
  });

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

  it("ends the run where the craft goes into the air of a body it has no figures for, never flying it as airless", async () => {
    const withMunAir = (atmosphere: { depth?: number } | undefined) => {
      const input = inOrbit([steps.transfer, steps.capture, steps.land]);
      const system = stockSystem(UT);
      return {
        ...input,
        system: {
          ...system,
          bodies: system.bodies.map((b) => {
            if (b.name !== "Mun") return b;
            const { atmosphere: _, ...rest } = b;
            return atmosphere ? { ...rest, atmosphere } : rest;
          }),
        },
      };
    };
    for (const [atmosphere, below] of [
      [{ depth: 50_000 }, 50_000],
      [{}, Number.POSITIVE_INFINITY],
      [undefined, Number.POSITIVE_INFINITY],
    ] as const) {
      const input = withMunAir(atmosphere);
      const run = await simulate(input, {
        paths: keplerPaths,
        aero: stockAero,
        pilot: planPilot(input.body, input.system),
      });
      expect(run.error).toBe("the air of Mun is not known");
      expect(run.outcome).toMatchObject({ kind: "flying" });
      expect(run.events.some((e) => e.text === "Enter Mun SOI")).toBe(true);
      const aboutMun = run.samples.filter((s) => s.body === "Mun");
      expect(aboutMun.every((s) => s.flight.altitudeAsl >= below)).toBe(true);
    }
  });

  it("gives the main run of a craft in flight the burn it planned for the Transfer step, through every pilot wrapped round the plan's", async () => {
    const prediction = await predict(inOrbit([steps.transfer]), {
      paths: keplerPaths,
      batches: 0,
    });
    const main = prediction?.runs.find((r) => r.run === 0);
    expect(main?.transferBurn).toMatchObject({ step: steps.transfer.id });
    expect(main?.transferBurn?.t).toBeGreaterThan(0);
    expect(
      Math.hypot(
        main?.transferBurn?.prograde ?? 0,
        main?.transferBurn?.normal ?? 0,
        main?.transferBurn?.radial ?? 0,
      ),
    ).toBeGreaterThan(800);
  });

  it("corrects every drawn run until the next correction is no smaller than the last, and meets the step in all of them", async () => {
    const prediction = await predict(inOrbit([steps.transfer]), {
      paths: keplerPaths,
      batches: 1,
    });
    const drawn = (prediction?.runs ?? []).filter((r) => r.weight > 0);
    expect(drawn).toHaveLength(8);
    for (const run of drawn) {
      expect(Number.isFinite(run.arrival?.periapsis)).toBe(true);
      const declined = run.declinedCorrection;
      if (!declined)
        throw new Error(`run ${run.run} stopped correcting for another reason`);
      /*
       * What the pilot left is the correction it declined: its size is found
       * by bisection to within `resolution` of the one that takes the whole
       * miss out, and the miss moves by `missPerDv` for each m/s of it.
       *
       * The arrival the flight reports is not asserted against that. It sits
       * up to about 2 m from the arrival the pilot reckons, because the pilot
       * reads its miss from the encounter its path search finds at the edge
       * of the target's sphere of influence, and the flight from its own
       * crossing.
       */
      expect(Math.abs(declined.miss)).toBeLessThanOrEqual(
        declined.missPerDv * (declined.dv + declined.resolution / 2),
      );
    }
    expect(
      prediction?.feasibility.find((f) => f.stepId === "mun"),
    ).toMatchObject({
      stepId: "mun",
      of: 8,
      met: 8,
    });
  });
});

describe("circularising after a lofted climb", async () => {
  it("holds the burn on the horizon, so the apoapsis stays near the one the plan asks for", async () => {
    const input: PredictionInput = {
      ...munCraft(),
      plan: { steps: [steps.launch, steps.orbit] },
    };
    /* A nose held 2° high lofts the climb, so circularising begins well short of the apoapsis with most of the speed still to gain. */
    const run = await simulate(input, {
      paths: keplerPaths,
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
  });
});

describe("a transfer from a parking orbit tilted out of the Mun's plane", async () => {
  const bodies = [
    ...stockSystem(UT).bodies,
    {
      name: "Minmus",
      parent: "Kerbin",
      radius: 60_000,
      mu: 1.7658e9,
      soi: 2_247_428,
      orbit: {
        sma: 47_000_000,
        ecc: 0,
        inc: 6,
        lan: 78,
        argPe: 38,
        meanAnomalyAtEpoch: 0.9,
        epoch: 0,
      },
    },
  ];
  const system = new SolarSystem(
    "Kerbin",
    bodies,
    UT,
    conicPlaces({ ut: UT, bodies }),
  );
  const tilted = (degrees: number) => {
    const tilt = (degrees * Math.PI) / 180;
    return {
      pos: [R1, 0, 0] as Vec3,
      vel: [0, V1 * Math.cos(tilt), V1 * Math.sin(tilt)] as Vec3,
    };
  };

  it.each([
    ["Mun", 0],
    ["Mun", 3],
    ["Mun", 6],
    ["Minmus", 0],
    ["Minmus", 6],
  ] as const)("reaches %s at the periapsis asked for in one burn from an orbit tilted %d°", async (target, degrees) => {
    const state = tilted(degrees);
    const plan = await planTransfer(
      system,
      "Kerbin",
      state,
      0,
      target,
      15_000,
      100,
      searchCoast,
    );
    if (!plan) throw new Error("no plan");
    const there = coast(state, KERBIN_MU, plan.at);
    const miss = await arrivalMiss(
      system,
      "Kerbin",
      { pos: there.pos, vel: add(there.vel, plan.burn) },
      plan.at,
      target,
      15_000,
      2 * (plan.arrivalAt - plan.at),
      searchCoast,
    );
    expect(Math.abs(miss ?? Number.POSITIVE_INFINITY)).toBeLessThan(50);
  });

  it("brings a path that left along its own orbit into the Mun's plane with a burn across it", async () => {
    const state = tilted(3);
    const plan = await planTransfer(
      system,
      "Kerbin",
      state,
      0,
      "Mun",
      15_000,
      100,
      searchCoast,
    );
    expect(plan).toBeDefined();
    if (!plan) return;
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
    const miss = async (s: { pos: Vec3; vel: Vec3 }) =>
      await arrivalMisses(
        system,
        "Kerbin",
        s,
        halfway,
        "Mun",
        15_000,
        within,
        searchCoast,
      );
    /* Tilted 3°, the path aims tens of kilometres out of the Mun's plane. */
    expect(Math.abs((await miss(mid))?.out ?? 0)).toBeGreaterThan(10_000);
    const fix = await planPlaneCorrection(
      system,
      "Kerbin",
      mid,
      halfway,
      "Mun",
      15_000,
      within,
      searchCoast,
    );
    expect(fix).toBeDefined();
    if (!fix) return;
    /* Made halfway across, where the craft is slow and the Mun still well ahead, the plane change is a few m/s. */
    expect(Math.hypot(fix.along, fix.normal)).toBeLessThan(60);
    const along = normalize(mid.vel);
    const across = normalize(cross(mid.pos, mid.vel));
    const after = await miss({
      pos: mid.pos,
      vel: add(
        mid.vel,
        add(scale(along, fix.along), scale(across, fix.normal)),
      ),
    });
    expect(Math.abs(after?.across ?? Number.NaN)).toBeLessThan(100);
    expect(Math.abs(after?.out ?? Number.NaN)).toBeLessThan(1_000);
  });

  it("waits for the node of the two planes after a launch 2° off its heading, as the Maneuver Planner does, and arrives at the periapsis asked for", async () => {
    const input = toMun();
    const level = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
    });
    const tilted = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
      hand: { pitchError: 0, headingError: 2, throttleDelay: 0, stageDelay: 0 },
    });
    expect(Math.abs((tilted.arrival?.periapsis ?? 0) - 15_000)).toBeLessThan(
      1_000,
    );
    const soi = (r: typeof level) =>
      r.events.find((e) => e.text === "Enter Mun SOI")?.t ?? Number.NaN;
    /* A tilted orbit may wait for the Mun to reach the node of the two planes, which comes round twice a Mun orbit, and then for the craft to reach its place. */
    const parkingOrbit = 2 * Math.PI * Math.sqrt(R1 ** 3 / KERBIN_MU);
    expect(Math.abs(soi(tilted) - soi(level))).toBeLessThan(
      MUN_PERIOD / 2 + parkingOrbit,
    );
  });
});

describe("a transfer the craft does not arrive from", async () => {
  it("says so for the Transfer step, so the step shows why it was not met", async () => {
    /* A periapsis far outside the Mun's sphere of influence, which no transfer passes at. */
    const input: PredictionInput = {
      ...toMun(),
      plan: {
        steps: [
          steps.launch,
          steps.orbit,
          {
            ...steps.transfer,
            inputs: { to: "Mun", arrivalPeriapsis: value("m", 5_000_000) },
          },
        ],
      },
    };
    const run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
    });
    expect(
      run.steps.find((s) => s.stepId === "mun")?.reachedAt,
    ).toBeUndefined();
    expect(run.refused).toBeUndefined();
    const stopped = run.events.filter((e) => e.critical);
    expect(stopped.map((e) => [e.kind, e.text, e.step])).toEqual([
      ["note", "No encounter with Mun", "mun"],
    ]);
  });
});

describe("a transfer burn that outlasts the stage it began on", () => {
  /*
   * Kerbal X as the game described it in the editor, with a plan to launch,
   * circle at 80 km and pass the Mun at 15 km. Its core runs dry seconds into
   * the transfer burn. The next stage holds only the decoupler that drops the
   * core, and the upper engine lights on the stage after that, so for a moment
   * of the burn no engine is lit.
   */
  const recorded = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/kerbal-x-mun.input.json", import.meta.url),
      "utf8",
    ),
  );
  const { ut, ...craft } = recorded;
  const input: PredictionInput = { ...craft, system: stockSystem(ut) };

  it("drops the spent core, lights the next engine and reaches the Mun", async () => {
    const run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
      record: "track",
    });
    const burn = run.events.find((e) => e.text === "Transfer burn to Mun");
    const cut = run.events.find(
      (e) => e.text === "Engines cut on the transfer",
    );
    expect(burn).toBeDefined();
    expect(cut).toBeDefined();
    const pressed = run.events.filter(
      (e) => e.kind === "stage" && e.t > (burn?.t ?? 0) && e.t < (cut?.t ?? 0),
    );
    expect(pressed).toHaveLength(2);
    expect(
      run.steps.find((s) => s.stepId === "transfer-3")?.reachedAt,
    ).toBeDefined();
    expect(run.outcome).toMatchObject({ kind: "orbit", body: "Mun" });
    if (run.outcome.kind !== "orbit") return;
    expect(run.outcome.periapsis).toBeGreaterThan(10_000);
    expect(run.outcome.periapsis).toBeLessThan(20_000);
  });

  it.each([
    1, 15, 22, 25,
  ])("lights the next engine to correct its path when the stage runs dry around the end of the burn, on drawn run %i", async (n) => {
    const run = await flyRun(input, n, { paths: keplerPaths, batches: 4 });
    expect(run?.outcome).toMatchObject({ kind: "orbit", body: "Mun" });
    if (run?.outcome.kind !== "orbit") return;
    expect(run.outcome.periapsis).toBeGreaterThan(10_000);
    expect(run.outcome.periapsis).toBeLessThan(20_000);
  });

  /*
   * The answer the main run and the first batch of drawn runs reach, as the
   * search that asks the game for one try at a time reached it: each run's
   * burns, its encounter and its periapsis at the Mun. Asking fewer or more
   * tries at once must not move any of it.
   */
  const answer: {
    kind: string;
    body: string;
    periapsis: number;
    events: [number, string][];
  }[] = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/kerbal-x-mun.answer.json", import.meta.url),
      "utf8",
    ),
  );

  it("flies every run to the answer the search reached a try at a time, with its tries gathered into requests no one of which overloads the game", {
    timeout: 300_000,
  }, async () => {
    /* This flies nine full Kerbal X runs to the Mun, and CI runs it about 12 times slower than a box does. */
    let requests = 0;
    let tries = 0;
    let largest = 0;
    const prediction = await predict(input, {
      paths: {
        paths: async (asks) => {
          requests++;
          tries += asks.length;
          const answers = await keplerPaths.paths(asks);
          let points = 0;
          for (const a of answers ?? [])
            if (a && a.kind !== "refused") points += a.states.length;
          largest = Math.max(largest, points);
          return answers;
        },
      },
      batches: 1,
    });
    const runs = prediction?.runs ?? [];
    expect(runs).toHaveLength(answer.length);
    runs.forEach((run, i) => {
      const was = answer[i];
      expect(run.outcome).toMatchObject({ kind: was.kind, body: was.body });
      if (run.outcome.kind !== "orbit") return;
      expect(Math.abs(run.outcome.periapsis - was.periapsis)).toBeLessThan(1);
      const events = run.events.filter((e) => e.kind !== "stage");
      expect(events.map((e) => e.text)).toEqual(was.events.map(([, t]) => t));
      events.forEach((e, j) => {
        expect(Math.abs(e.t - was.events[j][0])).toBeLessThan(0.1);
      });
    });
    /* Each limit is on one request, since a longer flight rightly makes more of them. */
    expect(tries / requests).toBeGreaterThanOrEqual(8);
    expect(largest).toBeLessThanOrEqual(2_000);
  });
});
