import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { inRunFrame } from "./frame";
import { type IntakeAir, LiveCraft } from "./liveCraft";
import { planPilot } from "./pilot/planPilot";
import { predict } from "./predict";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import { recordedCraft } from "./test/fixtures";
import { hopPilot } from "./test/hopPilot";
import { RAPIER_JET, RAPIER_ROCKET, withRapier } from "./test/rapier";
import type { PartEngine } from "./types";

const G0 = 9.80665;
const GROUND = { density: 1.225, mach: 0 };
const SPACE = { density: 0, mach: 0 };
/** Tonnes a unit of liquid fuel or of oxidizer weighs. */
const DENSITY = 0.005;

const craft = (switches = true) => withRapier(recordedCraft().craft, switches);

/** The craft with its engine alight and, where it breathes air, at full thrust. */
function lit(switches = true): LiveCraft {
  const live = new LiveCraft(craft(switches));
  live.fireStage();
  live.spool(1, 60);
  return live;
}
const thrust = (live: LiveCraft, pressureAtm: number, air = GROUND) =>
  live.burns(1, pressureAtm, air).reduce((sum, b) => sum + b.thrust, 0);
const empty = (live: LiveCraft, resource: string) =>
  live.adjust(resource, -live.amountOf(resource));

describe("an engine that changes from breathing air to its own oxidizer", () => {
  it("breathes air on the ground, and burns its oxidizer at full thrust once the air is too thin", () => {
    const live = lit();
    live.breathe(GROUND);
    expect(thrust(live, 1)).toBeCloseTo(105, 6);
    live.breathe(SPACE);
    expect(thrust(live, 0, SPACE)).toBeCloseTo(180, 6);
    const [burn] = live.burns(1, 0, SPACE);
    expect(burn.part.engine).toBe(RAPIER_ROCKET);
    expect(burn.massFlow).toBeCloseTo(180 / (305 * G0), 9);
    const oxidizer = live.amountOf("Oxidizer");
    live.consume([burn], 1);
    expect(live.amountOf("Oxidizer")).toBeLessThan(oxidizer);
  });

  it("changes as the air cuts its flow under the share the game puts it out at, and not before", () => {
    /* At rest the flow follows the density alone, which the part file has at 0.09 of full for a density of 0.018. */
    const live = lit();
    live.breathe({ density: 0.018 * 1.225, mach: 0 });
    expect(live.modeVersion).toBe(0);
    live.breathe({ density: 0.01 * 1.225, mach: 0 });
    expect(live.modeVersion).toBe(1);
  });

  it("keeps burning its oxidizer back in thick air, and breathes again only once that is gone", () => {
    const live = lit();
    live.breathe(SPACE);
    live.breathe(GROUND);
    expect(thrust(live, 0)).toBeCloseTo(180, 6);
    empty(live, "Oxidizer");
    live.breathe(SPACE);
    expect(live.modeVersion).toBe(1);
    live.breathe(GROUND);
    expect(live.modeVersion).toBe(2);
    expect(thrust(live, 1)).toBe(0);
    live.spool(1, 1);
    expect(thrust(live, 1)).toBeCloseTo(105 * (1 - 0.996 ** 50), 6);
  });

  it("stays as it is with no oxidizer to change to, before it is lit, and where only the player changes it", () => {
    const dry = lit();
    empty(dry, "Oxidizer");
    const unlit = new LiveCraft(craft());
    const byHand = lit(false);
    for (const live of [dry, unlit, byHand]) {
      live.breathe(SPACE);
      expect(live.modeVersion).toBe(0);
    }
    expect(thrust(byHand, 0, SPACE)).toBe(0);
  });

  it("counts the oxidizer among what it can burn once it has changed", () => {
    const live = lit();
    const fuel = live.amountOf("LiquidFuel") * DENSITY;
    expect(live.litPropellantMass()).toBeCloseTo(fuel, 9);
    live.breathe(SPACE);
    expect(live.litPropellantMass()).toBeCloseTo(
      fuel + live.amountOf("Oxidizer") * DENSITY,
      9,
    );
  });

  it("has both its modes turned into the run's frame", () => {
    const tilted: PartEngine = {
      ...RAPIER_ROCKET,
      thrustPosition: [0, -1, 0.5],
    };
    const source = craft();
    const turned = inRunFrame({
      ...source,
      parts: source.parts.map((p) =>
        p.engine ? { ...p, engine: tilted, otherMode: tilted } : p,
      ),
    }).parts.find((p) => p.engine);
    expect(turned?.otherMode).toEqual(turned?.engine);
    expect(turned?.otherMode?.thrustPosition).not.toEqual([0, -1, 0.5]);
  });
});

describe("the Δv left with an engine that breathes air, worked by hand", () => {
  const { mass } = lit().massProperties();
  /* 360 units of liquid fuel and 440 of oxidizer, which the rocket burns 9 to 11, so both run out together. */
  const asJet = 3200 * G0 * Math.log(mass / (mass - 360 * DENSITY));
  const asRocket = 305 * G0 * Math.log(mass / (mass - 800 * DENSITY));
  const total = (live: LiveCraft) =>
    live.remainingDv(0).reduce((sum, row) => sum + row.dvVac, 0);
  const inAir = (live: LiveCraft, air: IntakeAir) => {
    live.breathe(air);
    return live;
  };
  const withEngine = (engine: PartEngine, otherMode?: PartEngine) => {
    const source = recordedCraft().craft;
    return {
      ...source,
      parts: source.parts.map((p) =>
        p.engine ? { ...p, engine, ...(otherMode ? { otherMode } : {}) } : p,
      ),
    };
  };
  const AT_ONCE: PartEngine = { ...RAPIER_JET, accelerationSpeed: undefined };

  it("is the jet's in air that keeps it lit, before it is lit, idle and with its throttle cut", () => {
    const live = inAir(new LiveCraft(craft()), GROUND);
    expect(total(live)).toBeCloseTo(asJet, 0);
    live.fireStage();
    expect(total(live)).toBeCloseTo(asJet, 0);
    live.spool(1, 60);
    expect(total(live)).toBeCloseTo(asJet, 0);
    live.spool(0, 60);
    expect(total(live)).toBeCloseTo(asJet, 0);
  });

  it("is the rocket's in air too thin for the jet, and once it has changed", () => {
    expect(total(inAir(new LiveCraft(craft()), SPACE))).toBeCloseTo(
      asRocket,
      0,
    );
    const changed = inAir(lit(), SPACE);
    expect(changed.modeVersion).toBe(1);
    expect(total(changed)).toBeCloseTo(asRocket, 0);
    expect(total(inAir(changed, GROUND))).toBeCloseTo(asRocket, 0);
  });

  it("is a jet's of one mode where the air keeps it lit, and nothing where it does not", () => {
    for (const engine of [RAPIER_JET, AT_ONCE]) {
      const live = new LiveCraft(withEngine(engine));
      expect(total(inAir(live, GROUND))).toBeCloseTo(asJet, 0);
      expect(total(inAir(live, SPACE))).toBe(0);
    }
  });

  it("gives a stage one row however far its jet has built up", () => {
    const live = inAir(new LiveCraft(craft()), GROUND);
    live.fireStage();
    for (let i = 0; i < 200; i++) {
      live.spool(i < 100 ? 1 : 0, 0.5);
      expect(live.remainingDv(1)).toHaveLength(1);
    }
  });

  it("gives a stage one row for a burn of many hours", () => {
    const live = new LiveCraft(
      withEngine({ ...RAPIER_ROCKET, thrustLimiter: 0.001 }),
    );
    const rows = live.remainingDv(0);
    expect(rows).toHaveLength(1);
    expect(rows[0].burnTime).toBeGreaterThan(20_000);
    expect(rows[0].dvVac).toBeCloseTo(asRocket, 0);
  });

  it("counts an engine lit after an earlier stage has burned in the mode that needs no air", () => {
    const above = craft();
    const engine = above.parts.find((p) => p.engine);
    if (!engine) throw new Error("no engine");
    const booster = (stage: number) => ({
      ...engine,
      id: "booster",
      otherMode: undefined,
      dryMass: 1,
      stage,
      crossfeed: false,
      stackAttachments: [],
      resources: [
        { name: "SolidFuel", amount: 100, maxAmount: 100, density: 0.0075 },
      ],
      engine: {
        ...RAPIER_ROCKET,
        propellants: [{ name: "SolidFuel", ratio: 1 }],
      },
    });
    const live = inAir(
      new LiveCraft({
        ...above,
        parts: [...above.parts, booster(engine.stage + 1)],
      }),
      GROUND,
    );
    const rows = live.remainingDv(0);
    expect(rows).toHaveLength(2);
    expect(rows[1].thrustVac).toBeCloseTo(180, 6);
    expect(live.breathing().size).toBe(0);
    live.fireStage();
    expect(live.remainingDv(0)[1].thrustVac).toBeCloseTo(180, 6);
    live.drain("booster", "SolidFuel", 100);
    expect(live.remainingDv(0)[0].thrustVac).toBeCloseTo(105, 6);
  });

  it("goes on in the other mode where the first runs out of a fuel of its own", () => {
    const source = craft();
    const live = new LiveCraft({
      ...source,
      parts: source.parts.map((p) =>
        p.engine
          ? {
              ...p,
              resources: [
                {
                  name: "Kerosene",
                  amount: 100,
                  maxAmount: 100,
                  density: DENSITY,
                },
              ],
              engine: {
                ...RAPIER_JET,
                propellants: [
                  { name: "IntakeAir", ratio: 6 },
                  { name: "Kerosene", ratio: 1 },
                ],
              },
            }
          : p,
      ),
    });
    const start = mass + 100 * DENSITY;
    expect(total(inAir(live, GROUND))).toBeCloseTo(
      3200 * G0 * Math.log(start / mass) + asRocket,
      0,
    );
  });
});

describe("a flight on an engine of two modes", () => {
  const input = (switches: boolean) => ({
    ...recordedCraft(),
    craft: craft(switches),
    plan: { steps: [] },
  });
  const fly = (switches: boolean) =>
    simulate(input(switches), {
      aero: stockAero,
      pilot: hopPilot({ heading: 90, pitch: 85, apoapsis: 90_000 }),
    });
  const oxidizer = (s: Awaited<ReturnType<typeof fly>>["samples"][number]) =>
    s.resources?.Oxidizer?.current ?? Number.NaN;

  it("climbs on the air, then on its oxidizer above it, and out of the atmosphere", async () => {
    const { samples, apex } = await fly(true);
    const low = samples.filter(
      (s) => s.t > 5 && s.flight.altitudeAsl < 10_000 && s.t < apex.t,
    );
    expect(low.length).toBeGreaterThan(5);
    for (const s of low) expect(oxidizer(s)).toBe(440);
    expect(samples.some((s) => oxidizer(s) < 400)).toBe(true);
    expect(apex.altitude).toBeGreaterThan(70_000);
  });

  it("never touches its oxidizer where only the player changes the mode", async () => {
    const { samples, apex } = await fly(false);
    expect(samples.every((s) => oxidizer(s) === 440)).toBe(true);
    expect(apex.altitude).toBeLessThan(70_000);
  });

  it("is said to assume the intakes give air enough, whichever mode it starts in", async () => {
    const started = input(true);
    const rocketFirst = {
      ...started,
      craft: {
        ...started.craft,
        parts: started.craft.parts.map((p) =>
          p.engine ? { ...p, engine: p.otherMode, otherMode: p.engine } : p,
        ),
      },
    };
    const prediction = await predict(rocketFirst, { batches: 1 });
    expect(prediction?.gaps).toContain("intake-air");
  });
});

describe("the Δv the steps of a jet's flight use", () => {
  /** What burning from one mass to another gives, in m/s. */
  const burnt = (isp: number, from: number, to: number) =>
    isp * G0 * Math.log(from / to);
  type Run = Awaited<ReturnType<typeof simulate>>;
  const wet = (s: Run["samples"][number]) => s.propulsion.totalMass;
  const oxidizer = (s: Run["samples"][number]) =>
    s.resources?.Oxidizer?.current ?? Number.NaN;

  it("is only what a launch burnt on the air and then on its oxidizer, and the step starts with what the pad held", async () => {
    const input = {
      ...recordedCraft(),
      craft: craft(),
      plan: {
        steps: [
          {
            id: "up",
            kind: "launch",
            inputs: {
              heading: value("°", 90),
              clearAltitude: value("m", 40_000),
            },
          },
        ],
      },
    };
    const { samples, steps } = await simulate(input, {
      aero: stockAero,
      pilot: planPilot(input.body, input.system),
      sampleInterval: 0.1,
    });
    const [up] = steps;
    if (up.reachedAt === undefined) throw new Error("never climbed");
    const at = up.reachedAt;
    const flown = samples.filter((s) => s.t <= at + 1e-6);
    const last = flown[flown.length - 1];
    const changed = flown.filter((s) => oxidizer(s) === 440).at(-1);
    if (!changed) throw new Error("never breathed air");
    expect(oxidizer(last)).toBeLessThan(440);
    const used =
      burnt(3200, wet(samples[0]), wet(changed)) +
      burnt(305, wet(changed), wet(last));
    expect(Math.abs((up.dvUsed ?? Number.NaN) - used)).toBeLessThan(
      used * 0.02,
    );
    const { median } = (await predict(input, { batches: 0 }))?.feasibility[0]
      ?.dvLeftAtStart ?? { median: Number.NaN };
    expect(median).toBeCloseTo(samples[0].dv.summary.totalDvVac, 0);
  });

  it.each([
    ["of two modes", craft()],
    [
      "of one mode",
      {
        ...craft(),
        parts: craft().parts.map((p) => ({ ...p, otherMode: undefined })),
      },
    ],
  ])("never goes negative or jumps as the throttle is cut in the air and opened again, with an engine %s", async (_, flown) => {
    const steps = ["lit", "cut", "idle", "open"].map((id) => ({
      id,
      kind: "launch",
      inputs: {},
    }));
    const ends: [string, number][] = [
      ["lit", 20],
      ["cut", 26],
      ["idle", 32],
      ["open", 40],
    ];
    const pilot: Pilot = {
      id: "test:cut",
      begin: () => {
        const reached = new Map<string, number>();
        let staged = false;
        return {
          reached,
          covers: new Set(steps.map((s) => s.id)),
          events: [],
          error: undefined,
          finished: false,
          step: (s) => {
            for (const [id, at] of ends)
              if (s.t >= at && !reached.has(id)) reached.set(id, s.t);
            const stage = staged ? 0 : 1;
            staged = true;
            return {
              throttle: s.t >= 20 && s.t < 32 ? 0 : 1,
              attitude: { kind: "heading", heading: 90, pitch: 88 },
              stage,
              parachutes: false,
            };
          },
        };
      },
    };
    const run = await simulate(
      { ...recordedCraft(), craft: flown, plan: { steps } },
      { aero: stockAero, pilot, sampleInterval: 0.2 },
    );
    const inTime = run.samples.filter((s) => s.t <= 40);
    expect(inTime.at(-1)?.flight.altitudeAsl).toBeGreaterThan(200);
    let before = inTime[0].dv.summary.totalDvVac;
    for (const s of inTime) {
      const now = s.dv.summary.totalDvVac;
      expect(s.dv.stages).toHaveLength(1);
      expect(now).toBeLessThanOrEqual(before + 1e-6);
      expect(before - now).toBeLessThan(10);
      before = now;
    }
    const first = wet(inTime[0]);
    let mass = first;
    for (const [id, at] of ends) {
      const step = run.steps.find((s) => s.stepId === id);
      const then = inTime.filter((s) => s.t <= at + 1e-6).at(-1);
      if (!then) throw new Error("no sample");
      expect(step?.dvUsed).toBeGreaterThanOrEqual(0);
      expect(
        Math.abs((step?.dvUsed ?? Number.NaN) - burnt(3200, mass, wet(then))),
      ).toBeLessThan(10);
      mass = wet(then);
    }
  });
});
