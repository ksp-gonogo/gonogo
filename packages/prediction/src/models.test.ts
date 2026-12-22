import type {
  Pilot,
  PilotCommand,
  PilotState,
  PredictionCondition,
  PredictionEnvironment,
  PredictionModel,
  PredictionPanel,
  PredictionProcess,
  PredictionUllageSettings,
} from "@ksp-gonogo/sitrep-sdk";
import { PREDICTION_DATA_TO_SEND, value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { LiveCraft } from "./liveCraft";
import { normalize } from "./math";
import { type BodyHeatAt, ModelRun, type ModelStep, modelGaps } from "./models";
import { withInstantSteps } from "./pilot/instantSteps";
import { planPilot } from "./pilot/planPilot";
import { predict } from "./predict";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { SHIPPED_ULLAGE } from "./test/ullageSettings";
import { keplerPaths } from "./testing/keplerPaths";
import { type BodyThermalFigures, bodyThermalStats } from "./thermal";
import type {
  CraftPart,
  PlanStep,
  PredictionInput,
  PredictionRun,
} from "./types";
import { advanceTrack, relightFailChance, settledTrack } from "./ullage";

const PROBE = "236635546";
const TERRIER = "2886162814";
const TERRIER_TITLE = 'LV-909 "Terrier" Liquid Fuel Engine';
/** The electric charge the craft carries: the probe core's, the processor part's and two batteries'. */
const CHARGE = 9.999088372113436 + 4.999544186056718 + 2 * 99.99088372113418;

const toOrbit: PlanStep[] = [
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
];

const input = (...models: PredictionModel[]): PredictionInput => ({
  ...munCraft(),
  system: stockSystem(77_560),
  plan: { steps: toOrbit },
  models,
});

const fly = (i: PredictionInput, maxTime?: number) =>
  simulate(i, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: planPilot(i.body, i.system),
    maxTime,
  });

/** Seconds of the ascent that take in its first staging, at about 73 s, and the steering before it. */
const PAST_FIRST_STAGING = 90;

const flyInstant = (i: PredictionInput) =>
  simulate(i, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: withInstantSteps(planPilot(i.body, i.system)),
  });

const outOfPower = (
  perSecond: number,
  effects: NonNullable<PredictionModel["conditions"]>[number]["effects"],
  controlKeptBy?: string[],
): PredictionModel => ({
  id: "test.power",
  resources: [{ partId: PROBE, resource: "ElectricCharge", perSecond }],
  conditions: [
    {
      id: "flat",
      resource: "ElectricCharge",
      atOrBelow: 0,
      effects,
      mark: "Out of power",
      restoredMark: "Power restored",
      ...(controlKeptBy ? { controlKeptBy } : {}),
    },
  ],
});

/** A step of the models with the craft unturned, unsteered and in the light, at 100 km over Kerbin. */
const step = (over: Partial<ModelStep> = {}): ModelStep => ({
  t: 0,
  body: "Kerbin",
  altitude: 100_000,
  attitude: [0, 0, 0, 1],
  steering: 0,
  onPad: false,
  clamped: false,
  landed: false,
  zeroG: true,
  breathable: false,
  felt: 0,
  burnAcceleration: 0,
  pushed: [0, 0, 0],
  lag: [0, 0, 0],
  rate: [0, 0, 0],
  mass: 10,
  ...over,
});

/** Carries the models on from `from`, hop to hop to each change in what they run at, as a coast past the end of a flight does. */
const carryOn = (
  run: ModelRun,
  live: LiveCraft,
  from: number,
  at: (t: number) => Partial<ModelStep> = () => ({}),
  every = Number.POSITIVE_INFINITY,
): number => {
  let t = from;
  for (let n = 0; n < 1_000; n++) {
    const hop = Math.min(
      Math.max(run.untilNextCondition(live, step({ t, ...at(t) })), 1e-3),
      every,
    );
    if (!Number.isFinite(hop)) break;
    run.advance(live, step({ t: t + hop, ...at(t + hop) }), hop, true);
    t += hop;
  }
  return t;
};

/** The star straight up the run's +Z, at the launch body's distance. */
const SUN_UP = {
  direction: [0, 0, 1] as [number, number, number],
  distance: 13_599_840_256,
  radius: 261_600_000,
  shadowed: false,
  light: 1,
};

const marks = (run: PredictionRun, kind: "condition" | "ignition") =>
  run.events.filter((e) => e.kind === kind);

describe("a model's resource rates and conditions", () => {
  it("runs a craft out of charge where its rate says, to within a coast's step", async () => {
    const run = await fly(input(outOfPower(-1, [])));
    const flat = marks(run, "condition").find((e) => e.text === "Out of power");
    expect(flat?.t).toBeDefined();
    /* One unit a second from what the craft carries runs out at the charge in seconds; a coast through the top of the air is flown in half-second steps. */
    expect(Math.abs((flat?.t ?? 0) - CHARGE)).toBeLessThan(0.5);
  });

  it("runs on along the orbit past the end of the flight with the attitude held, to where the charge runs out", async () => {
    const run = await fly(input(outOfPower(-0.05, [])));
    expect(run.outcome.kind).toBe("orbit");
    expect(run.attitudeHeldFrom).toBe(run.outcome.t);
    const flat = marks(run, "condition").find((e) => e.text === "Out of power");
    /* A twentieth of a unit a second from the start runs out at twenty times the charge, on the coast's ten-second steps. */
    expect(Math.abs((flat?.t ?? 0) - 20 * CHARGE)).toBeLessThan(10);
    /* The amounts end at the mark, or one least hop of a millisecond past it where rounding left a trace of charge there. */
    expect(run.resources?.at(-1)?.t).toBeCloseTo(flat?.t ?? 0, 2);
    expect(run.resources?.at(-1)?.amounts.ElectricCharge.current).toBe(0);
  });

  it("carries the models on past the end of the flight to where the charge runs out, flown and not projected", async () => {
    const run = await fly(input(outOfPower(-0.005, [])));
    const out = marks(run, "condition").find((e) => e.text === "Out of power");
    expect(out).toBeDefined();
    expect(out?.projected).toBeUndefined();
    expect(
      Math.abs((out?.t ?? 0) - 200 * CHARGE) / (200 * CHARGE),
    ).toBeLessThan(1e-6);
    expect(run.coast?.end).toBe("steady");
  });

  it("stops the next stage firing while a condition takes staging away", async () => {
    const free = await fly(input(), PAST_FIRST_STAGING);
    const held = await fly(
      input(outOfPower(-1_000, ["no-staging"])),
      PAST_FIRST_STAGING,
    );
    expect(free.stages.length).toBeGreaterThan(1);
    expect(held.stages.map((s) => s.stage)).toEqual([free.stages[0].stage]);
  });

  it("leaves the craft unsteered while a condition takes steering away, and steered while a part keeps control", async () => {
    const drift = await fly(
      input(outOfPower(-1_000, ["no-steering"])),
      PAST_FIRST_STAGING,
    );
    const after = drift.samples.filter((s) => s.t > 1);
    expect(
      after.every((s) => s.control.pitch === 0 && s.control.yaw === 0),
    ).toBe(true);

    const held = await fly(
      input(outOfPower(-1_000, ["no-steering"], [PROBE])),
      PAST_FIRST_STAGING,
    );
    expect(
      held.samples.some(
        (s) => s.t > 1 && (s.control.pitch !== 0 || s.control.yaw !== 0),
      ),
    ).toBe(true);
  });

  it("takes no command while control is lost: the throttle stays, nothing stages and nothing steers", async () => {
    const free = await fly(input(), PAST_FIRST_STAGING);
    const lost = await fly(
      input(outOfPower(-1_000, ["no-control"])),
      PAST_FIRST_STAGING,
    );
    expect(lost.stages.map((s) => s.stage)).toEqual([free.stages[0].stage]);
    const after = lost.samples.filter((s) => s.t > 1);
    expect(after.every((s) => s.control.throttle === 1)).toBe(true);
    expect(after.every((s) => s.control.pitch === 0)).toBe(true);
  });

  it("scales a process by the value a place factor gives where it holds and where it does not", () => {
    const drawn = (landed: boolean, factor: object) => {
      const run = new ModelRun(
        [
          {
            id: "test.place",
            processes: [
              {
                partId: PROBE,
                inputs: { ElectricCharge: 1 },
                outputs: {},
                factors: [{ kind: "landed", ...factor }],
              },
            ],
          },
        ],
        munCraft().craft.parts,
        undefined,
      );
      const live = new LiveCraft(munCraft().craft);
      const before = live.amountOf("ElectricCharge");
      run.advance(live, step({ landed }), 0);
      run.advance(live, step({ t: 10, landed }), 10);
      return before - live.amountOf("ElectricCharge");
    };
    const comfort = { valueWhere: 2, valueElsewhere: 0.5 };
    expect(drawn(true, comfort)).toBeCloseTo(20, 9);
    expect(drawn(false, comfort)).toBeCloseTo(5, 9);
    /* With neither given the factor is the 1 or 0 it always was. */
    expect(drawn(true, {})).toBeCloseTo(10, 9);
    expect(drawn(false, {})).toBe(0);
  });

  it("draws and makes the resource only while its rate's terms hold, and lifts a condition the resource climbs out of", () => {
    const run = new ModelRun(
      [
        {
          id: "test.solar",
          resources: [
            { partId: PROBE, resource: "ElectricCharge", perSecond: -2 },
            {
              partId: PROBE,
              resource: "ElectricCharge",
              perSecond: 3,
              when: { kind: "sunlit" },
            },
          ],
          conditions: outOfPower(0, []).conditions,
        },
      ],
      munCraft().craft.parts,
      undefined,
    );
    const live = new LiveCraft(munCraft().craft);
    const dark = step({ star: { ...SUN_UP, shadowed: true } });
    run.advance(live, dark, 0);
    run.advance(live, { ...dark, t: 50 }, 50);
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(CHARGE - 100, 6);
    run.advance(live, { ...dark, t: 400 }, 350);
    expect(live.amountOf("ElectricCharge")).toBe(0);
    expect(run.effects().size).toBe(0);
    run.advance(live, step({ t: 410, star: SUN_UP }), 10);
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(10, 6);
    expect(run.events.map((e) => e.text)).toEqual([
      "Out of power",
      "Power restored",
    ]);
  });

  it("lists the environment events a model places, one already past included, without marking the Timeline", () => {
    const run = new ModelRun(
      [
        {
          id: "test.weather",
          environmentEvents: [
            { id: "storm-0", kind: "storm-departs", atUt: 700 },
            { id: "storm-0", kind: "storm-arrives", atUt: 1900 },
          ],
        },
      ],
      munCraft().craft.parts,
      undefined,
      false,
      [],
      {},
      1000,
    );
    expect(run.any).toBe(true);
    expect(
      run.events.map((e) => [e.kind, e.t, e.environment?.kind, e.passing]),
    ).toEqual([
      ["environment", -300, "storm-departs", true],
      ["environment", 900, "storm-arrives", true],
    ]);
  });

  it("leaves out a model another stands in for, its gaps with it", async () => {
    const replaced = {
      ...outOfPower(-1_000, ["no-staging"]),
      gaps: [{ id: "a", label: "Left out A" }],
    };
    const instead: PredictionModel = {
      id: "test.instead",
      replaces: ["test.power"],
      gaps: [{ id: "b", label: "Left out B" }],
    };
    const prediction = await predict(input(replaced, instead), {
      paths: keplerPaths,
      batches: 0,
    });
    const run = prediction?.runs[0];
    expect(run?.stages.length).toBeGreaterThan(1);
    expect(prediction?.modelGaps).toEqual([{ id: "b", label: "Left out B" }]);
  });
});

describe("a model's limits on engines", () => {
  it("does not light an engine that lights on a launch clamp only, once no clamp holds the craft", async () => {
    const run = await fly(
      input({
        id: "test.rf",
        engines: [{ partId: TERRIER, groundOnly: true }],
      }),
    );
    expect(marks(run, "ignition").map((e) => e.text)).toContain(
      `Ground ignition only: ${TERRIER_TITLE}`,
    );
    expect(
      run.steps.find((s) => s.stepId === "orbit")?.reachedAt,
    ).toBeUndefined();
  });

  it("does not light an engine again once its ignitions are spent", async () => {
    const run = await fly(
      input({ id: "test.rf", engines: [{ partId: TERRIER, ignitions: 1 }] }),
    );
    const refused = marks(run, "ignition");
    expect(refused.map((e) => e.text)).toEqual([
      `No ignitions left: ${TERRIER_TITLE}`,
    ]);
    /* The one ignition is the light at staging. The refused one is the burn to circularise, after the coast. */
    const staged = run.stages[1].t;
    expect(refused[0].t).toBeGreaterThan(staged + 30);
  });

  it("counts no Δv for an engine with no ignitions left, once it has stopped burning", async () => {
    const free = await fly(input());
    const run = await fly(
      input({ id: "test.rf", engines: [{ partId: TERRIER, ignitions: 1 }] }),
    );
    const left = (from: typeof run, t: number) =>
      from.samples.filter((s) => s.t <= t).at(-1)?.dv.summary.totalDvVac;
    const [refused] = marks(run, "ignition");
    const burning = run.stages[1].t + 5;
    expect(left(run, burning)).toBeCloseTo(left(free, burning) ?? 0, 6);
    expect(left(free, refused.t - 5)).toBeGreaterThan(100);
    expect(left(run, refused.t - 5)).toBe(0);
    expect(run.samples.at(-1)?.dv.summary.totalDvVac).toBe(0);
  });

  it("reads the Δv a step used as what it burned, not what its engine can no longer light for", async () => {
    const used = (run: Awaited<ReturnType<typeof fly>>) =>
      run.steps.find((s) => s.dvUsed !== undefined)?.dvUsed;
    const free = used(await fly(input()));
    const once = used(
      await fly(
        input({ id: "test.rf", engines: [{ partId: TERRIER, ignitions: 2 }] }),
      ),
    );
    expect(free).toBeGreaterThan(0);
    expect(once).toBeCloseTo(free ?? 0, 6);
  });

  const ullage = (
    over: Partial<PredictionUllageSettings> = {},
    ventedBy?: string[],
  ): PredictionModel => ({
    id: "test.ullage",
    engines: [
      {
        partId: TERRIER,
        ullage: {
          settings: { ...SHIPPED_ULLAGE, ...over },
          ...(ventedBy ? { ventedBy } : {}),
        },
      },
    ],
  });

  it("holds the propellant where the last burn left it while a boiling propellant is aboard, and lets it unsettle when none is", async () => {
    const aboard = munCraft().craft.parts.flatMap((p) =>
      p.resources.filter((r) => r.amount > 0).map((r) => r.name),
    )[0];
    const vented = await fly(input(ullage({}, [aboard])));
    expect(marks(vented, "ignition")).toEqual([]);
    expect(
      vented.steps.find((s) => s.stepId === "orbit")?.reachedAt,
    ).toBeDefined();
    const dry = await fly(input(ullage({}, ["Missing"])));
    expect(marks(dry, "ignition").map((e) => e.text)).toEqual([
      `Propellants floating: ${TERRIER_TITLE}`,
    ]);
  });

  it("fails a relight in free fall on the main run when the coast has left the propellant unsettled, and lights it when the game's stability power makes failing unlikely", async () => {
    const failing = await fly(input(ullage()));
    expect(marks(failing, "ignition").map((e) => e.text)).toEqual([
      `Propellants floating: ${TERRIER_TITLE}`,
    ]);
    const sturdy = await fly(input(ullage({ stabilityPower: 0 })));
    expect(marks(sturdy, "ignition")).toEqual([]);
    expect(
      sturdy.steps.find((s) => s.stepId === "orbit")?.reachedAt,
    ).toBeDefined();
  });

  it("judges each relight by the run's own draw: a propellant the coast left part-settled fails the light for a low draw and holds for a high one", () => {
    const still = { along: 0, across: 0, turn: 0, roll: 0 };
    /* The coast, found from the port itself, at which the chance is neither nought nor one. */
    let coast = 1;
    while (coast < 120) {
      const bounds = advanceTrack(
        settledTrack(),
        coast,
        still,
        SHIPPED_ULLAGE,
        true,
      ).bounds;
      const chance = relightFailChance(bounds, 5, SHIPPED_ULLAGE);
      if (chance > 0.3 && chance < 0.7) break;
      coast += 1;
    }
    expect(coast).toBeLessThan(120);
    const light = (draw: number) => {
      const run = new ModelRun([ullage()], munCraft().craft.parts, draw);
      const live = new LiveCraft(munCraft().craft);
      for (
        let i = 0;
        i < 8 && !live.wanting(1).some((p) => p.id === TERRIER);
        i++
      )
        live.fireStage();
      run.advance(live, step({ t: 0, onPad: true }), 0);
      run.advance(live, step({ t: coast }), coast);
      run.ignite(live, 1, step({ t: coast, burnAcceleration: 5 }));
      return run.events.map((e) => e.text);
    };
    expect(light(0.05)).toEqual([`Propellants floating: ${TERRIER_TITLE}`]);
    expect(light(0.95)).toEqual([]);
  });

  it("keeps the propellant settled for the 0.4 s the game's average of the acceleration takes to forget a thrust, and not past it", () => {
    /* A burn of 20 m/s² for a second, then the stage decelerating in air at 4 m/s² for `gap` seconds before the next engine lights. */
    const lightAfter = (gap: number) => {
      const run = new ModelRun([ullage()], munCraft().craft.parts, 0.5);
      const live = new LiveCraft(munCraft().craft);
      for (
        let i = 0;
        i < 8 && !live.wanting(1).some((p) => p.id === TERRIER);
        i++
      )
        live.fireStage();
      run.advance(live, step({ t: 0, onPad: true }), 0);
      run.advance(live, step({ t: 1, pushed: [0, 20, 0] }), 1);
      run.advance(live, step({ t: 1 + gap, pushed: [0, -4, 0] }), gap);
      run.ignite(live, 1, step({ t: 1 + gap, burnAcceleration: 5 }));
      return run.events.map((e) => e.text);
    };
    expect(lightAfter(0.3)).toEqual([]);
    expect(lightAfter(0.6)).toEqual([`Propellants floating: ${TERRIER_TITLE}`]);
  });

  describe("a step that settles the propellant before the relight", () => {
    /* Four RV-105 blocks on the probe core, as the stock part is configured, and the monopropellant they burn. */
    const parts = (power: number, mono: number) =>
      munCraft().craft.parts.map((p) =>
        p.id === PROBE
          ? {
              ...p,
              rcs: Array.from({ length: 4 }, () => ({
                thrusterPower: power,
                thrustLimiter: 1,
                fullThrust: false,
                fullThrustMin: 0.2,
                isp: [
                  { x: 0, y: 240 },
                  { x: 1, y: 100 },
                ],
                propellants: [{ name: "MonoPropellant", ratio: 1 }],
                thrusterDirections: [
                  [0, 1, 0] as [number, number, number],
                  [0, -1, 0] as [number, number, number],
                  [1, 0, 0] as [number, number, number],
                  [-1, 0, 0] as [number, number, number],
                ],
              })),
              resources: [
                ...p.resources,
                {
                  name: "MonoPropellant",
                  amount: mono,
                  maxAmount: 30,
                  density: 0.004,
                },
              ],
            }
          : p,
      );
    const plan = (settle: boolean): PlanStep[] => [
      { id: "up", kind: "launch", inputs: { heading: 90 } },
      ...(settle
        ? [
            {
              id: "settle",
              kind: "settle-propellant",
              inputs: { source: "RCS", duration: value("s", 5) },
            },
          ]
        : []),
      { id: "orbit", kind: "reach-orbit", inputs: { body: "Kerbin" } },
    ];
    /* Coasts a minute with nothing acting, which leaves the propellant unsettled, then lights the engine. */
    const relight = (
      power: number,
      mono: number,
      settle: boolean,
      change: (craft: CraftPart[]) => CraftPart[] = (craft) => craft,
    ) => {
      const craft = change(parts(power, mono));
      const run = new ModelRun([ullage()], craft, 0.5, false, plan(settle));
      const live = new LiveCraft({ ...munCraft().craft, parts: craft });
      for (
        let i = 0;
        i < 8 && !live.wanting(1).some((p) => p.id === TERRIER);
        i++
      )
        live.fireStage();
      run.advance(live, step({ t: 0, onPad: true }), 0);
      run.advance(live, step({ t: 60, inFlight: "orbit", mass: 4 }), 60);
      run.ignite(
        live,
        1,
        step({ t: 60, inFlight: "orbit", mass: 4, burnAcceleration: 5 }),
      );
      return run.events.map((e) =>
        e.quantity
          ? `${e.text} ${e.quantity.magnitude} ${e.quantity.unit}`
          : e.text,
      );
    };
    const floating = `Propellants floating: ${TERRIER_TITLE}`;

    it("flies a plan with the step to an orbit its engine reaches, where the same craft without it fails the relight", async () => {
      const craft = parts(1, 30);
      const flown = (settle: boolean) =>
        flyInstant({
          ...input(ullage()),
          craft: { ...munCraft().craft, parts: craft },
          plan: {
            steps: [
              toOrbit[0],
              /* One step for the light at staging and one for the relight after the coast. */
              ...(settle ? ["settleA", "settleB"] : []).map((id) => ({
                id,
                kind: "settle-propellant",
                inputs: { source: "RCS", duration: value("s", 5) },
              })),
              toOrbit[1],
            ],
          },
        });
      const without = await flown(false);
      expect(marks(without, "ignition").map((e) => e.text)).toEqual([
        `Propellants floating: ${TERRIER_TITLE}`,
      ]);
      const settled = await flown(true);
      expect(marks(settled, "ignition")).toEqual([]);
      expect(
        settled.steps.find((x) => x.stepId === "orbit")?.reachedAt,
      ).toBeDefined();
    });

    it("names the settling step and the seconds its source burned on the mark", async () => {
      const craft = parts(1, 30);
      const flown = await flyInstant({
        ...input(ullage()),
        craft: { ...munCraft().craft, parts: craft },
        plan: {
          steps: [
            toOrbit[0],
            {
              id: "settleA",
              kind: "settle-propellant",
              inputs: { source: "RCS", duration: value("s", 5) },
            },
            toOrbit[1],
          ],
        },
      });
      expect(
        flown.events.find((e) => e.text.startsWith("Settle propellant")),
      ).toMatchObject({ step: "settleA", seconds: 5 });
    });

    it("fails the relight with no step and holds it with the thrusters firing ahead of it", () => {
      expect(relight(1, 30, false)).toEqual([floating]);
      expect(relight(1, 30, true)).toEqual(["Settle propellant: RCS for 5 s"]);
    });

    it("uses its settling steps one to a light, in the order they stand, and leaves a light after the last unsettled", () => {
      const craft = parts(1, 30);
      const twice: PlanStep[] = [
        plan(false)[0],
        ...[1, 2].map((i) => ({
          id: `settle${i}`,
          kind: "settle-propellant",
          inputs: { source: "RCS", duration: value("s", 5) },
        })),
        plan(false)[1],
      ];
      const run = new ModelRun([ullage()], craft, 0.5, false, twice);
      const live = new LiveCraft({ ...munCraft().craft, parts: craft });
      for (
        let i = 0;
        i < 8 && !live.wanting(1).some((p) => p.id === TERRIER);
        i++
      )
        live.fireStage();
      run.advance(live, step({ t: 0, onPad: true }), 0);
      let t = 0;
      const light = () => {
        run.ignite(live, 0, step({ t: t + 1, inFlight: "orbit", mass: 4 }));
        t += 61;
        run.advance(live, step({ t, inFlight: "orbit", mass: 4 }), 60);
        run.ignite(
          live,
          1,
          step({ t, inFlight: "orbit", mass: 4, burnAcceleration: 5 }),
        );
      };
      const settles = () =>
        run.events.filter((e) => e.text.startsWith("Settle propellant")).length;
      light();
      light();
      expect(settles()).toBe(2);
      expect(run.events.filter((e) => e.kind === "ignition")).toEqual([]);
      light();
      expect(settles()).toBe(2);
      expect(run.events.map((e) => e.text).slice(-1)).toEqual([
        `Propellants floating: ${TERRIER_TITLE}`,
      ]);
    });

    it("fires only the motors it is asked for and lets them burn out, so the next pair is left for the next light", () => {
      const craft = munCraft().craft.parts.map((p) => (p.id === PROBE ? p : p));
      const motors = ["m1", "m2", "m3", "m4"].map((id) => ({
        ...craft[0],
        id,
        title: "Sepratron I",
        parentId: PROBE,
        stage: -1,
        engine: {
          maxThrust: 18,
          thrustLimiter: 1,
          throttleLocked: true,
          isp: [{ x: 0, y: 250 }],
          propellants: [{ name: "SolidFuel", ratio: 1 }],
          gimbalRange: 0,
          thrustPosition: [0, 0, 0] as [number, number, number],
          thrustDirection: [0, 1, 0] as [number, number, number],
        },
        resources: [
          { name: "SolidFuel", amount: 34, maxAmount: 34, density: 0.0075 },
        ],
        rcs: undefined,
      }));
      const all = [...munCraft().craft.parts, ...motors] as never;
      const steps: PlanStep[] = [
        plan(false)[0],
        {
          id: "a",
          kind: "settle-propellant",
          inputs: { source: "Sepratron I", duration: value("s", 1), count: 2 },
        },
        plan(false)[1],
      ];
      const run = new ModelRun([ullage()], all, 0.5, false, steps);
      const live = new LiveCraft({ ...munCraft().craft, parts: all });
      for (
        let i = 0;
        i < 8 && !live.wanting(1).some((p) => p.id === TERRIER);
        i++
      )
        live.fireStage();
      run.advance(live, step({ t: 0, onPad: true }), 0);
      run.advance(live, step({ t: 60, inFlight: "orbit", mass: 4 }), 60);
      run.ignite(
        live,
        1,
        step({ t: 60, inFlight: "orbit", mass: 4, burnAcceleration: 5 }),
      );
      const left = live.tanks();
      /* A motor that cannot be shut down burns out whatever time was asked: the first two are empty, the other two untouched. */
      expect(left.m1.SolidFuel).toBeLessThan(1e-6);
      expect(left.m2.SolidFuel).toBeLessThan(1e-6);
      expect(left.m3.SolidFuel).toBe(34);
      expect(left.m4.SolidFuel).toBe(34);
      expect(run.events).toMatchObject([
        {
          text: "Settle propellant: Sepratron I for",
          quantity: { unit: "s" },
        },
      ]);
    });

    it("still fails the relight, and says why, when the thrusters give too little thrust", () => {
      expect(relight(0.0001, 30, true)).toEqual([
        "Settle propellant: RCS for 5 s",
        "Settling too weak: RCS gives 0.0001 m/s²",
        floating,
      ]);
    });

    it("says there is no propellant to settle with when the tanks hold none", () => {
      expect(relight(1, 0, true)).toEqual([
        "No propellant to settle with: RCS",
        floating,
      ]);
    });

    it("says there is no propellant to settle with when no part carries the thrusters' propellant", () => {
      const noMono = (craft: CraftPart[]) =>
        craft.map((p) => ({
          ...p,
          resources: p.resources.filter((r) => r.name !== "MonoPropellant"),
        }));
      expect(relight(1, 30, true, noMono)).toEqual([
        "No propellant to settle with: RCS",
        floating,
      ]);
    });

    it("credits no settling, and says the flow is not known, when the thrusters' specific impulse is not known", () => {
      const noIsp = (craft: CraftPart[]) =>
        craft.map((p) =>
          p.rcs ? { ...p, rcs: p.rcs.map((m) => ({ ...m, isp: [] })) } : p,
        );
      expect(relight(1, 30, true, noIsp)).toEqual([
        "Propellant flow not known: RCS",
        floating,
      ]);
    });

    it("says how long the thrusters burned when the propellant ran out before the time asked", () => {
      /* The monopropellant for two seconds of four blocks at 0.01 kN a thruster. */
      const twoSeconds =
        2 * ((4 * 0.01 * 1000) / (240 * 9.80665) / 1000 / 0.004);
      expect(relight(0.01, twoSeconds, true)).toEqual([
        "Settle propellant: RCS for 2 s",
        "Settling cut short: RCS burns 2 s",
        floating,
      ]);
    });
  });

  it("gives each drawn run a draw of its own for the relights, and the main run none", async () => {
    /* The draws are made before the flight, so ten seconds of it carry them all. */
    const options = { paths: keplerPaths, batches: 1, maxTime: 10 };
    const prediction = await predict(input(ullage()), options);
    const drawn = (prediction?.runs ?? []).filter((r) => r.weight > 0);
    expect(drawn.length).toBeGreaterThan(1);
    expect(drawn.every((r) => r.draws.ullage !== undefined)).toBe(true);
    const plain = await predict(input(), options);
    expect(plain?.runs[1].draws.ullage).toBeUndefined();
  });
});

describe("sunlight", () => {
  const system = new SolarSystem(
    "Kerbin",
    stockSystem(0).bodies,
    0,
    stockSystem(0).ephemeris,
  );
  it("is full on the star's side of the launch body, and none in its shadow", () => {
    const sunlight = (p: readonly [number, number, number]) => {
      const star = system.star("Kerbin", p, 0);
      return star?.shadowed ? 0 : (star?.light ?? Number.NaN);
    };
    /* At 700 km from Kerbin's centre, whichever of the four directions in its equator lies nearest away from the star is inside the shadow's 600 km. */
    const around = [
      [700_000, 0, 0],
      [-700_000, 0, 0],
      [0, 700_000, 0],
      [0, -700_000, 0],
    ] as const;
    const light = around.map(sunlight);
    expect(Math.min(...light)).toBe(0);
    expect(Math.max(...light)).toBeCloseTo(1, 3);
  });
});

describe("a solar panel's output and the supply a module needs", () => {
  const part = munCraft().craft.parts.find((p) => p.id === PROBE);
  const panelRun = (panel: PredictionPanel) => {
    const run = new ModelRun(
      [
        {
          id: "test.panel",
          resources: [
            {
              partId: PROBE,
              resource: "ElectricCharge",
              perSecond: 2,
              when: { kind: "sunlit" },
              panel,
            },
          ],
        },
      ],
      [{ ...(part as NonNullable<typeof part>), rotation: [0, 0, 0, 1] }],
      undefined,
      true,
    );
    const live = new LiveCraft(munCraft().craft);
    live.adjust("ElectricCharge", -CHARGE);
    return { run, live };
  };
  const madeAt = (panel: PredictionPanel, star = SUN_UP) => {
    const { run, live } = panelRun(panel);
    run.advance(live, step({ star }), 0);
    return run.series[0].parts[PROBE]?.ElectricCharge ?? 0;
  };
  /* The star 60° off the panel's face, which looks along the run's +Z, the game's -Z. */
  const aslant = {
    ...SUN_UP,
    direction: [Math.sin(Math.PI / 3), 0, Math.cos(Math.PI / 3)] as [
      number,
      number,
      number,
    ],
  };
  const face = [0, 0, -1] as const;

  it("follows the cosine of the angle to the star for a flat panel, and makes nothing facing away", () => {
    expect(
      madeAt({ shape: "flat", tracking: false, normal: face }, aslant),
    ).toBeCloseTo(1, 9);
    expect(
      madeAt(
        { shape: "flat", tracking: false, normal: face },
        { ...SUN_UP, direction: [0, 0, -1] },
      ),
    ).toBe(0);
  });

  it("makes the game's share for a cylindrical, a spherical and a tracking panel, and nothing in shadow", () => {
    /* One minus the size of the cosine, over pi. */
    expect(
      madeAt({ shape: "cylindrical", tracking: false, normal: face }, aslant),
    ).toBeCloseTo((2 * 0.5) / Math.PI, 9);
    expect(madeAt({ shape: "spherical", tracking: false, normal: face })).toBe(
      0.5,
    );
    expect(
      madeAt({ shape: "flat", tracking: true, normal: face }, aslant),
    ).toBe(2);
    expect(
      madeAt(
        { shape: "flat", tracking: true, normal: face },
        { ...SUN_UP, shadowed: true },
      ),
    ).toBe(0);
  });

  it("follows the panel's curve at the star's distance, and turns with the craft", () => {
    const curve = [
      { x: 0, y: 2 },
      { x: 2 * SUN_UP.distance, y: 0 },
    ];
    expect(
      madeAt({
        shape: "flat",
        tracking: true,
        normal: face,
        distanceCurve: curve,
      }),
    ).toBeCloseTo(2, 9);
    /* The craft turned a quarter about +X points the panel's face along -Y, away from a star up +Z. */
    const { run, live } = panelRun({
      shape: "flat",
      tracking: false,
      normal: face,
    });
    const quarter = Math.SQRT1_2;
    run.advance(
      live,
      step({ star: SUN_UP, attitude: [quarter, 0, 0, quarter] }),
      0,
    );
    expect(run.series[0].parts[PROBE]?.ElectricCharge ?? 0).toBeCloseTo(0, 9);
  });

  it("falls off with the square of the distance from the star's surface for a panel rated at a distance", () => {
    const rated = {
      shape: "flat",
      tracking: true,
      normal: face,
      ratedDistance: SUN_UP.distance,
      distanceCurve: [
        { x: 0, y: 5 },
        { x: 1e12, y: 5 },
      ],
    } as const;
    for (const distance of [9_832_684_544, 20_726_155_264, 68_773_560_320])
      expect(madeAt(rated, { ...SUN_UP, distance })).toBeCloseTo(
        2 * (SUN_UP.distance / (distance - SUN_UP.radius)) ** 2,
        9,
      );
  });

  it("stops a module only once the craft makes less than its share of what is drawn, and runs a rate as hard as the craft steers", () => {
    const supply = (made: number, share: number) => {
      const run = new ModelRun(
        [
          {
            id: "test.supply",
            resources: [
              { partId: PROBE, resource: "ElectricCharge", perSecond: -1 },
              { partId: PROBE, resource: "ElectricCharge", perSecond: made },
              {
                partId: PROBE,
                resource: "ElectricCharge",
                perSecond: -10,
                when: { kind: "steering" },
              },
            ],
            conditions: [
              {
                id: "short",
                resource: "ElectricCharge",
                atOrBelow: 0,
                supplyBelow: share,
                effects: ["no-transmit"],
              },
            ],
          },
        ],
        munCraft().craft.parts,
        undefined,
      );
      const live = new LiveCraft(munCraft().craft);
      live.adjust("ElectricCharge", -CHARGE);
      run.advance(live, step(), 0);
      const unsteered = run.effects().has("no-transmit");
      run.advance(live, step({ steering: 0.1 }), 0);
      return [unsteered, run.effects().has("no-transmit")];
    };
    /* Making 0.6 of 1 drawn is short of everything but a share of half; steering at 0.1 draws 1 more, so 0.6 of 2. */
    expect(supply(0.6, 0.5)).toEqual([false, true]);
    expect(supply(0.6, 0.9)).toEqual([true, true]);
    expect(supply(0.95, 0.9)).toEqual([false, true]);
  });
});

describe("a model's processes and consequences", () => {
  const scrubber: PredictionModel = {
    id: "test.scrubber",
    processes: [
      {
        partId: PROBE,
        inputs: { ElectricCharge: 1 },
        outputs: { Oxygen: 2 },
        dumps: ["Oxygen"],
      },
    ],
    conditions: [
      {
        id: "dry",
        resource: "ElectricCharge",
        atOrBelow: 0,
        effects: [],
        mark: "Charge out",
        followedBy: { afterSeconds: 30, mark: "Later" },
      },
    ],
  };
  const flown = () => {
    const run = new ModelRun(
      [scrubber],
      munCraft().craft.parts,
      undefined,
      true,
    );
    const live = new LiveCraft(munCraft().craft);
    run.advance(live, step(), 0);
    return { run, live };
  };

  it("runs at the share of its rate its stored inputs allow, and makes nothing once an input is gone", () => {
    const { run, live } = flown();
    let t = 0;
    for (let i = 0; i < 6; i++) {
      t += 50;
      run.advance(live, step({ t }), 50);
    }
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(0, 9);
    const rates = run.series.map((s) => s.parts[PROBE]?.Oxygen ?? 0);
    expect(rates[1]).toBe(2);
    expect(rates.at(-1)).toBeCloseTo(0, 9);
  });

  it("does not mark a store empty since the start as run out, and still marks what follows", () => {
    const run = new ModelRun(
      [
        {
          id: "test.empty",
          processes: [
            { partId: PROBE, inputs: { Nitrogen: 1 }, outputs: {}, dumps: [] },
          ],
          conditions: [
            {
              id: "out.Nitrogen",
              resource: "Nitrogen",
              atOrBelow: 0,
              effects: [],
              mark: "Nitrogen out",
              followedBy: { afterSeconds: 30, mark: "Later" },
            },
          ],
        },
      ],
      munCraft().craft.parts,
      undefined,
      true,
    );
    const live = new LiveCraft(munCraft().craft);
    for (let t = 0; t <= 100; t += 50)
      run.advance(live, step({ t }), t === 0 ? 0 : 50);
    expect(run.events.map((e) => e.text)).toEqual(["Later"]);
  });

  it("marks a consequence the stated time after its condition begins, once", () => {
    const { run, live } = flown();
    let t = 0;
    for (let i = 0; i < 10; i++) {
      t += 50;
      run.advance(live, step({ t }), 50);
    }
    const marks = run.events.filter((e) => e.text === "Later");
    expect(marks).toHaveLength(1);
    const began = run.events.find((e) => e.text === "Charge out");
    expect(marks[0].t).toBe((began?.t ?? 0) + 30);
  });

  it("carries the models on past the end of the flight to the condition and its consequence, flown and not projected", () => {
    const { run, live } = flown();
    run.advance(live, step({ t: 10 }), 10);
    run.advance(live, step({ t: 20 }), 10);
    carryOn(run, live, 20);
    const texts = run.events.map((e) => e.text);
    expect(texts).toEqual(["Charge out", "Later"]);
    expect(run.events.some((e) => e.projected)).toBe(false);
  });

  it("says which condition an event is about, whether it is a consequence and whether it is projected, apart from its words", () => {
    const { run, live } = flown();
    let t = 0;
    for (let i = 0; i < 10; i++) {
      t += 50;
      run.advance(live, step({ t }), 50);
    }
    const flown_ = run.events.filter((e) => e.kind === "condition");
    expect(
      flown_.map((e) => [
        e.condition === undefined,
        e.consequence,
        e.projected,
      ]),
    ).toEqual([
      [false, undefined, undefined],
      [false, true, undefined],
    ]);
    const again = flown();
    again.run.advance(again.live, step({ t: 10 }), 10);
    again.run.advance(again.live, step({ t: 20 }), 10);
    carryOn(again.run, again.live, 20);
    expect(again.run.events.map((e) => [e.consequence, e.projected])).toEqual([
      [undefined, undefined],
      [true, undefined],
    ]);
  });

  const runOf = (models: PredictionModel[]) => {
    const run = new ModelRun(models, munCraft().craft.parts, undefined, true);
    const live = new LiveCraft(munCraft().craft);
    run.advance(live, step(), 0);
    run.advance(live, step({ t: 10 }), 10);
    return { run, live, rates: run.series.at(-1)?.parts[PROBE] ?? {} };
  };

  it("does not run a recipe that makes something while an input is one the craft holds none of", () => {
    const { rates } = runOf([
      {
        id: "t",
        processes: [
          {
            partId: PROBE,
            inputs: { ElectricCharge: 1, Mystery: 1 },
            outputs: { Oxygen: 2 },
            dumps: ["Oxygen"],
          },
        ],
      },
    ]);
    expect(rates.ElectricCharge ?? 0).toBe(0);
  });

  it("lets a recipe use what an earlier one made in the same step, though the craft stores none of it", () => {
    const { rates } = runOf([
      {
        id: "t",
        processes: [
          {
            partId: PROBE,
            inputs: { ElectricCharge: 0.5 },
            outputs: { Waste: 1 },
            dumps: ["Waste"],
          },
          {
            partId: PROBE,
            inputs: { Waste: 1, ElectricCharge: 0.5 },
            outputs: { Gas: 1 },
            dumps: ["Gas"],
          },
        ],
      },
    ]);
    expect(rates.Waste).toBeCloseTo(0, 9);
    expect(rates.Gas).toBeCloseTo(1, 9);
    expect(rates.ElectricCharge).toBeCloseTo(-1, 9);
  });

  it("holds a recipe back by room for an output that is not dumped, and not by one that is", () => {
    const stopped = runOf([
      {
        id: "t",
        processes: [
          { partId: PROBE, inputs: { ElectricCharge: 1 }, outputs: { Gas: 1 } },
        ],
      },
    ]);
    expect(stopped.rates.ElectricCharge ?? 0).toBe(0);
    const dumped = runOf([
      {
        id: "t",
        processes: [
          {
            partId: PROBE,
            inputs: { ElectricCharge: 1 },
            outputs: { Gas: 1 },
            dumps: ["Gas"],
          },
        ],
      },
    ]);
    expect(dumped.rates.ElectricCharge).toBeCloseTo(-1, 9);
  });

  it("holds a recipe that only draws, or only makes, back by neither", () => {
    const draws = runOf([
      {
        id: "t",
        processes: [
          { partId: PROBE, inputs: { Mystery: 1 }, outputs: {} },
          { partId: PROBE, inputs: {}, outputs: { Gas: 3 } },
        ],
      },
    ]);
    expect(draws.rates.Mystery).toBeCloseTo(-1, 9);
    expect(draws.rates.Gas).toBeCloseTo(3, 9);
  });

  it("runs a recipe under its factors only, and inverted ones where the condition does not hold", () => {
    const breathing: PredictionModel = {
      id: "t",
      processes: [
        {
          partId: PROBE,
          inputs: { Oxygen: 1 },
          outputs: {},
          factors: [{ kind: "breathable", invert: true }],
        },
        {
          partId: PROBE,
          inputs: { Ground: 1 },
          outputs: {},
          factors: [{ kind: "landed" }, { kind: "zero-g", invert: true }],
        },
      ],
    };
    const at = (over: Partial<ModelStep>) => {
      const run = new ModelRun(
        [breathing],
        munCraft().craft.parts,
        undefined,
        true,
      );
      const live = new LiveCraft(munCraft().craft);
      run.advance(live, step(over), 0);
      run.advance(live, step({ ...over, t: 10 }), 10);
      return run.series.at(-1)?.parts[PROBE] ?? {};
    };
    const orbit = at({});
    expect(orbit.Oxygen).toBeCloseTo(-1, 9);
    expect(orbit.Ground).toBeUndefined();
    const pad = at({ landed: true, zeroG: false, breathable: true });
    expect(pad.Oxygen).toBeUndefined();
    expect(pad.Ground).toBeCloseTo(-1, 9);
  });

  it("scales a recipe by the kelvin its surroundings are outside the survival band, and stops it where the temperature is unknown", () => {
    const climate: PredictionModel = {
      id: "t",
      processes: [
        {
          partId: PROBE,
          inputs: { Charge: 0.01 },
          outputs: {},
          factors: [{ kind: "temperature-difference" }],
        },
      ],
    };
    const draw = (temperature: number | undefined) => {
      const run = new ModelRun(
        [climate],
        munCraft().craft.parts,
        undefined,
        true,
      );
      const live = new LiveCraft(munCraft().craft);
      run.advance(live, step({ temperature }), 0);
      run.advance(live, step({ temperature, t: 10 }), 10);
      return run.series.at(-1)?.parts[PROBE]?.Charge;
    };
    expect(draw(145)).toBeCloseTo(-0.01 * 145, 9);
    expect(draw(445)).toBeCloseTo(-0.01 * 145, 9);
    expect(draw(297)).toBeUndefined();
    expect(draw(undefined)).toBeUndefined();
  });

  describe("the temperature of the surroundings from the environment", () => {
    const SIGMA = 5.670373e-8;
    const environment = {
      survivalTemperature: 295,
      homeBody: "Kerbin",
      starFlux: 1360,
      starFluxDistance: 1.36e10,
      backgroundFlux: 3.14e-6,
      stefanBoltzmann: SIGMA,
      bodies: {
        Kerbin: {
          albedo: 0.4,
          atmosphereDepth: 70_000,
          bodyFlux: 30,
          surfaceTemperature: 288,
        },
        Mun: { albedo: 0.1, atmosphereDepth: 0, bodyFlux: 2 },
      },
    };
    const climate: PredictionModel = {
      id: "t",
      environment,
      processes: [
        {
          partId: PROBE,
          inputs: { Charge: 0.01 },
          outputs: {},
          factors: [
            { kind: "temperature-difference", survival: 295, range: 5 },
          ],
        },
      ],
    };
    const draw = (over: Partial<ModelStep>) => {
      const run = new ModelRun(
        [climate],
        munCraft().craft.parts,
        undefined,
        true,
      );
      const live = new LiveCraft(munCraft().craft);
      const at = step({ landed: false, zeroG: true, ...over });
      run.advance(live, at, 0);
      run.advance(live, { ...at, t: at.t + 10 }, 10);
      return run.series.at(-1)?.parts[PROBE]?.Charge;
    };
    const star = (shadowed: boolean) => ({
      direction: [1, 0, 0] as [number, number, number],
      distance: 1.36e10,
      radius: 261_600_000,
      shadowed,
      light: 1,
    });

    it("works a sunlit orbit out as the climate rule's own formula does, to within 1 %", () => {
      /* The climate rule: total = solar + albedo flux + body flux + background, T = (total / sigma)^0.25, difference = max(|T - 295| - 5, 0). */
      const altitude = 100_000;
      const radius = 600_000;
      const reach = Math.min((radius + 70_000) / (radius + altitude), 1);
      const solar = 1360;
      const total =
        solar + solar * 0.4 * 1 * reach * reach + 30 * reach * reach + 3.14e-6;
      const difference = Math.abs((total / SIGMA) ** 0.25 - 295) - 5;
      const got = draw({
        body: "Kerbin",
        altitude,
        bodyRadius: radius,
        up: [1, 0, 0],
        star: star(false),
      });
      expect(got).toBeDefined();
      expect(Math.abs((got as number) / (-0.01 * difference) - 1)).toBeLessThan(
        0.01,
      );
    });

    it("works a pass through the body's shadow out with only the body's heat and the background", () => {
      const altitude = 100_000;
      const radius = 600_000;
      const reach = Math.min((radius + 70_000) / (radius + altitude), 1);
      const total = 30 * reach * reach + 3.14e-6;
      const difference = Math.abs((total / SIGMA) ** 0.25 - 295) - 5;
      const got = draw({
        body: "Kerbin",
        altitude,
        bodyRadius: radius,
        up: [-1, 0, 0],
        star: star(true),
      });
      expect(Math.abs((got as number) / (-0.01 * difference) - 1)).toBeLessThan(
        0.01,
      );
    });

    it("mixes in the air's temperature by how far up the air the craft has climbed, as the game's own temperature does", () => {
      /* The climate rule: T = air * (1 - k) + blackbody * k, with k = altitude / the air's depth, inside the air. */
      const altitude = 1000;
      const radius = 600_000;
      const reach = Math.min((radius + 70_000) / (radius + altitude), 1);
      const total =
        1360 + 1360 * 0.4 * 1 * reach * reach + 30 * reach * reach + 3.14e-6;
      const k = altitude / 70_000;
      const air = 288;
      const temperature = air * (1 - k) + (total / SIGMA) ** 0.25 * k;
      const difference = Math.abs(temperature - 295) - 5;
      const lowDown = {
        body: "Kerbin",
        altitude,
        bodyRadius: radius,
        up: [1, 0, 0] as [number, number, number],
        star: star(false),
        airTemperature: air,
      };
      /* A metre off the pad the surroundings are the air's, so there is next to no draw, where the star's light alone would call for the full orbital one. */
      expect(difference).toBeLessThan(0);
      expect(draw(lowDown)).toBeUndefined();
      const higher = draw({ ...lowDown, altitude: 30_000 });
      const k30 = 30_000 / 70_000;
      const reach30 = Math.min((radius + 70_000) / (radius + 30_000), 1);
      const total30 =
        1360 +
        1360 * 0.4 * reach30 * reach30 +
        30 * reach30 * reach30 +
        3.14e-6;
      const want =
        Math.abs(air * (1 - k30) + (total30 / SIGMA) ** 0.25 * k30 - 295) - 5;
      expect(Math.abs((higher as number) / (-0.01 * want) - 1)).toBeLessThan(
        0.01,
      );
    });

    it("takes the air's temperature from the environment's own curve, not the launch site's air as the flight model has it", () => {
      /* The flight model's air at the site is a warm afternoon (313 K); the game's temperature curve for the body reads 288.15 K at the ground. */
      const withCurve: PredictionModel = {
        ...climate,
        environment: {
          ...environment,
          bodies: {
            ...environment.bodies,
            Kerbin: {
              ...environment.bodies.Kerbin,
              airAltitude: [0, 35_000, 70_000],
              airTemperature: [288.15, 220, 190],
            },
          },
        },
      };
      const at = (altitude: number) => {
        const run = new ModelRun(
          [withCurve],
          munCraft().craft.parts,
          undefined,
          true,
        );
        const live = new LiveCraft(munCraft().craft);
        const s = step({
          landed: false,
          zeroG: false,
          body: "Kerbin",
          altitude,
          bodyRadius: 600_000,
          up: [1, 0, 0],
          star: star(false),
          airTemperature: 313,
        });
        run.advance(live, s, 0);
        run.advance(live, { ...s, t: 10 }, 10);
        return run.series.at(-1)?.parts[PROBE]?.Charge;
      };
      /* 288.15 K is 6.85 K from survivable, 1.85 K outside the band; 313 K would be 18 K, 13 K outside it. */
      const want = (Math.abs(288.15 - 295) - 5) * 0.01;
      expect(Math.abs((at(0) as number) / -want - 1)).toBeLessThan(0.01);
    });

    it("draws nothing landed on the home body, and takes the surface air landed elsewhere with air", () => {
      expect(
        draw({ body: "Kerbin", landed: true, zeroG: false, star: star(false) }),
      ).toBeUndefined();
    });

    it("stays without a temperature, and draws nothing, for a body it has no figures for", () => {
      expect(
        draw({
          body: "Eeloo",
          bodyRadius: 210_000,
          up: [1, 0, 0],
          star: star(false),
        }),
      ).toBeUndefined();
    });

    describe("of a craft whose shape the environment gives, as the life support works it out in flight", () => {
      /* The life support's planner draws 0.0437 EC/s for a 93.5 K difference: 4.674e-4 EC/s per kelvin. */
      const PER_KELVIN = 0.0437 / 93.5;
      /* A command pod's shape: solar cross section over emissivity times surface area is 0.49. */
      const pod = {
        solarCrossSection: 1.274,
        bodyCrossSection: 1.274,
        surfaceArea: 6.5,
        emissivity: 0.4,
      };
      const shaped = (bodies = environment.bodies): PredictionModel => ({
        ...climate,
        environment: { ...environment, bodies, craft: pod },
        processes: [
          {
            ...(climate.processes ?? [])[0],
            inputs: { Charge: PER_KELVIN },
          },
        ],
      });
      const drawShaped = (
        model: PredictionModel,
        heat: BodyHeatAt,
        over: Partial<ModelStep>,
      ) => {
        const run = new ModelRun(
          [model],
          munCraft().craft.parts,
          undefined,
          true,
        );
        run.heatFrom(heat, 4);
        const live = new LiveCraft(munCraft().craft);
        const at = step({ landed: false, zeroG: true, ...over });
        run.advance(live, at, 0);
        run.advance(live, { ...at, t: at.t + 10 }, 10);
        return run.series.at(-1)?.parts[PROBE]?.Charge;
      };
      /* Sim.TemperatureWithGeometry, written out. */
      const geometry = (
        solar: number,
        albedo: number,
        body: number,
        background: number,
      ) =>
        ((solar * pod.solarCrossSection +
          (albedo + body) * pod.bodyCrossSection +
          pod.emissivity * SIGMA * background ** 4 * pod.surfaceArea) /
          (pod.emissivity * SIGMA * pod.surfaceArea)) **
        0.25;
      const drawFor = (temperature: number) =>
        -PER_KELVIN * Math.max(Math.abs(temperature - 295) - 5, 0);
      const close = (got: number | undefined, want: number) =>
        expect(Math.abs((got ?? Number.NaN) / want - 1)).toBeLessThan(1e-9);

      it("draws within 5 % of the 0.014 EC/s the life support draws for a sunlit pod far from any body", () => {
        const got = drawShaped(shaped(), () => ({ albedo: 0, emissive: 0 }), {
          body: "Kerbin",
          altitude: 80_000_000,
          bodyRadius: 600_000,
          up: [1, 0, 0],
          star: star(false),
        });
        close(got, drawFor(geometry(1360, 0, 0, 4)));
        expect(Math.abs(-(got as number) / 0.014 - 1)).toBeLessThan(0.05);
      });

      it("warms a pod in the body's shadow by the body's heat alone", () => {
        const got = drawShaped(shaped(), () => ({ albedo: 0, emissive: 200 }), {
          body: "Kerbin",
          altitude: 100_000,
          bodyRadius: 600_000,
          up: [-1, 0, 0],
          star: star(true),
        });
        close(got, drawFor(geometry(0, 0, 200, 4)));
      });

      it("adds the light and heat GetAtmoThermalStats gives in a low Kerbin orbit, above the air", () => {
        const kerbin: BodyThermalFigures = {
          radius: 600_000,
          emissivity: 0.9,
          albedo: 0.35,
          solarDayLength: 21_600,
          coreTemperatureOffset: 0,
          rotationPeriod: 21_549.425,
          inclination: 0,
          air: {
            seaLevelTemperature: 288.15,
            latitudeTemperatureBias: [],
            latitudeTemperatureSunMult: [],
            axialTemperatureSunBias: [],
            axialTemperatureSunMult: [],
            eccentricityTemperatureBias: [],
          },
        };
        const up = normalize([0.6, -0.2, 0.7]);
        const heat: BodyHeatAt = (s) =>
          bodyThermalStats(kerbin, {
            sunDirection: [1, 0, 0],
            up: s.up ?? up,
            spinAxis: [0, 0, 1],
            altitude: s.altitude,
            starDistance: 13_599_840_256,
            solarLuminosity: 1360 * 4 * Math.PI * 13_599_840_256 ** 2,
            spaceTemperature: 4,
            stefanBoltzmann: SIGMA,
            starOrbit: { trueAnomalyDeg: 200, eccentricity: 0.1, share: 0.7 },
          });
        const stats = heat(step({ up, altitude: 80_000 }));
        expect(stats?.emissive).toBeGreaterThan(0);
        expect(stats?.albedo).toBeGreaterThan(0);
        const got = drawShaped(shaped(), heat, {
          body: "Kerbin",
          altitude: 80_000,
          bodyRadius: 600_000,
          up,
          star: star(false),
        });
        close(
          got,
          drawFor(geometry(1360, stats?.albedo ?? 0, stats?.emissive ?? 0, 4)),
        );
      });

      it("thins the star's light and the body's inside the air, against the air's own temperature", () => {
        const bodies = {
          ...environment.bodies,
          Kerbin: {
            ...environment.bodies.Kerbin,
            airAltitude: [0, 35_000, 70_000],
            airTemperature: [288.15, 220, 190],
            airDensity: [1.225, 0.01, 0],
          },
        };
        const up: [number, number, number] = [0.6, 0.8, 0];
        const got = drawShaped(
          shaped(bodies),
          () => ({ albedo: 100, emissive: 250 }),
          {
            body: "Kerbin",
            altitude: 17_500,
            bodyRadius: 600_000,
            up,
            star: star(false),
            airTemperature: 313,
          },
        );
        const density = (1.225 + 0.01) / 2;
        /* Sim.AtmosphereFactor through CelestialBody.GetSolarAtmosphericEffects and GetSolarPowerFactor. */
        const radiusFactor = (600_000 / 70_000) * -Math.log(1e-6);
        const sunDot = radiusFactor * 0.6;
        const airMass =
          Math.sqrt(sunDot * sunDot + 2 * radiusFactor + 1) - sunDot;
        const k = (1 - 0.15) * 1.225;
        const solar = 1360 * (k / (k + density * airMass * 0.15));
        /* Sim.CalculateDensityThermalLerp past a quarter of a kilogram per cubic metre. */
        const thinned = 0.0625 / density;
        const air = (288.15 + 220) / 2;
        close(got, drawFor(geometry(solar, 100 * thinned, 250 * thinned, air)));
      });

      it("falls back to the black body inside the air where the air's density was not given", () => {
        const over: Partial<ModelStep> = {
          body: "Kerbin",
          altitude: 17_500,
          bodyRadius: 600_000,
          up: [1, 0, 0],
          star: star(false),
          airTemperature: 280,
        };
        const heat: BodyHeatAt = () => ({ albedo: 100, emissive: 250 });
        const unshaped: PredictionEnvironment = environment;
        const blackBody = drawShaped(
          { ...shaped(), environment: unshaped },
          heat,
          over,
        );
        expect(blackBody).toBeDefined();
        expect(drawShaped(shaped(), heat, over)).toBe(blackBody);
      });

      it("leaves a craft of unknown shape on the black body, with the body's light and heat known", () => {
        const run = new ModelRun(
          [climate],
          munCraft().craft.parts,
          undefined,
          true,
        );
        run.heatFrom(() => ({ albedo: 500, emissive: 500 }), 4);
        const live = new LiveCraft(munCraft().craft);
        const at = step({
          landed: false,
          zeroG: true,
          body: "Kerbin",
          altitude: 100_000,
          bodyRadius: 600_000,
          up: [1, 0, 0],
          star: star(false),
        });
        run.advance(live, at, 0);
        run.advance(live, { ...at, t: 10 }, 10);
        const reach = 670_000 / 700_000;
        const total =
          1360 + 1360 * 0.4 * reach * reach + 30 * reach * reach + 3.14e-6;
        const want = -0.01 * (Math.abs((total / SIGMA) ** 0.25 - 295) - 5);
        close(run.series.at(-1)?.parts[PROBE]?.Charge, want);
      });
    });
  });
});

describe("a device a rate is gated by", () => {
  const lamp = (initially?: boolean): PredictionModel => ({
    id: "test.lamp",
    switches: [
      {
        id: "lamp",
        partId: PROBE,
        label: "Floodlight",
        ...(initially === undefined ? {} : { initially }),
        actions: [{ label: "Toggle Light", sets: "toggle" }],
      },
    ],
    resources: [
      {
        partId: PROBE,
        resource: "ElectricCharge",
        perSecond: -2,
        switch: "lamp",
      },
    ],
  });
  const run = (model: PredictionModel) => {
    const r = new ModelRun([model], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    r.advance(live, step({ t: 0 }), 0);
    return { r, live };
  };

  it("draws nothing while off, and draws from the moment it is switched on", () => {
    const { r, live } = run(lamp(false));
    r.advance(live, step({ t: 100 }), 100);
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(CHARGE, 6);
    r.devices.set("lamp", true);
    r.advance(live, step({ t: 150 }), 50);
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(CHARGE - 100, 6);
    r.devices.act(PROBE, "Toggle Light");
    r.advance(live, step({ t: 250 }), 100);
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(CHARGE - 100, 6);
  });

  it("draws while on from the start", () => {
    const { r, live } = run(lamp(true));
    r.advance(live, step({ t: 10 }), 10);
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(CHARGE - 20, 6);
  });

  it("is neither on nor off when the craft does not say, so what it gates does not run until it is set", () => {
    const { r, live } = run(lamp());
    r.advance(live, step({ t: 100 }), 100);
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(CHARGE, 6);
    expect(r.devices.state("lamp")).toBeUndefined();
    r.devices.set("lamp", true);
    r.advance(live, step({ t: 110 }), 10);
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(CHARGE - 20, 6);
  });

  it("gates a process the same way", () => {
    const model: PredictionModel = {
      id: "test.converter",
      switches: [
        { id: "conv", partId: PROBE, label: "Converter", initially: false },
      ],
      processes: [
        {
          partId: PROBE,
          inputs: { ElectricCharge: 1 },
          outputs: { Waste: 1 },
          dumps: ["Waste"],
          switch: "conv",
        },
      ],
    };
    const { r, live } = run(model);
    r.advance(live, step({ t: 10 }), 10);
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(CHARGE, 6);
    r.devices.set("conv", true);
    r.advance(live, step({ t: 20 }), 10);
    expect(live.amountOf("ElectricCharge")).toBeCloseTo(CHARGE - 10, 6);
  });
});

describe("a device whose state is not known", () => {
  /* A scanner that draws more charge than the craft holds for long, and a crew that is lost a while after the charge is gone. */
  const model = (initially?: boolean): PredictionModel => ({
    id: "test.scanner",
    switches: [
      {
        id: "scanner",
        partId: PROBE,
        label: "Scanner",
        ...(initially === undefined ? {} : { initially }),
      },
    ],
    resources: [
      {
        partId: PROBE,
        resource: "ElectricCharge",
        perSecond: -2,
        switch: "scanner",
      },
      { partId: PROBE, resource: "ElectricCharge", perSecond: -0.01 },
    ],
    conditions: [
      {
        id: "out",
        resource: "ElectricCharge",
        atOrBelow: 0,
        effects: [],
        mark: "Out of power",
        followedBy: { afterSeconds: 600, mark: "Crew lost" },
      },
    ],
  });
  const fly = (initially?: boolean) => {
    const r = new ModelRun(
      [model(initially)],
      munCraft().craft.parts,
      undefined,
    );
    const live = new LiveCraft(munCraft().craft);
    for (let t = 0; t <= 5_000; t += 50)
      r.advance(live, step({ t }), t === 0 ? 0 : 50);
    return r;
  };

  it("kills the crew with the scanner on, spares them with it off, and says neither with it not known", () => {
    const on = fly(true).events.map((e) => e.text);
    expect(on).toContain("Out of power");
    expect(on).toContain("Crew lost");

    const off = fly(false);
    expect(off.events.map((e) => e.text)).toEqual([]);
    expect(off.unknown()).toEqual([]);

    const unknown = fly();
    const said = unknown.events.map((e) => e.text);
    expect(said).not.toContain("Out of power");
    expect(said).not.toContain("Crew lost");
    expect(said).toEqual(["ElectricCharge not known"]);
    expect(unknown.unknown()).toEqual([
      { resource: "ElectricCharge", from: 0 },
    ]);
    /* Nor is a moment it runs out carried on to past the end of the flight, or looked for ahead. */
    expect(unknown.events.map((e) => e.text)).toEqual([
      "ElectricCharge not known",
    ]);
    expect(
      unknown.untilNextCondition(
        new LiveCraft(munCraft().craft),
        step({ t: 5_000 }),
      ),
    ).toBe(Number.POSITIVE_INFINITY);
  });

  it("calls the resource by the game's own display name where the input carries one, and by its name where it does not", () => {
    const named = new ModelRun(
      [model()],
      munCraft().craft.parts,
      undefined,
      false,
      [],
      {
        ElectricCharge: "Carga eléctrica",
      },
    );
    const live = new LiveCraft(munCraft().craft);
    named.advance(live, step({ t: 0 }), 0);
    expect(named.events.map((e) => e.text)).toEqual([
      "Carga eléctrica not known",
    ]);
    expect(named.unknown()).toEqual([
      { resource: "ElectricCharge", name: "Carga eléctrica", from: 0 },
    ]);
    const bare = new ModelRun([model()], munCraft().craft.parts, undefined);
    bare.advance(live, step({ t: 0 }), 0);
    expect(bare.events.map((e) => e.text)).toEqual([
      "ElectricCharge not known",
    ]);
  });

  it("stays not known once the device is set, because the draw it missed cannot be recovered", () => {
    const r = new ModelRun([model()], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    r.advance(live, step({ t: 0 }), 0);
    r.advance(live, step({ t: 100 }), 100);
    r.devices.set("scanner", true);
    r.advance(live, step({ t: 5_000 }), 4_900);
    expect(r.events.map((e) => e.text)).toEqual(["ElectricCharge not known"]);
    expect(r.unknown()).toHaveLength(1);
  });

  it("carries not known through a process to what it makes", () => {
    const converter: PredictionModel = {
      id: "test.chain",
      switches: [{ id: "c", partId: PROBE, label: "Converter" }],
      processes: [
        {
          partId: PROBE,
          inputs: { ElectricCharge: 1 },
          outputs: { Heat: 1 },
          dumps: ["Heat"],
          switch: "c",
        },
        {
          partId: PROBE,
          inputs: { Heat: 1 },
          outputs: { Cold: 1 },
          dumps: ["Cold"],
        },
      ],
    };
    const r = new ModelRun([converter], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    r.advance(live, step({ t: 0 }), 0);
    r.advance(live, step({ t: 10 }), 10);
    expect(
      r
        .unknown()
        .map((u) => u.resource)
        .sort(),
    ).toEqual(["Cold", "ElectricCharge", "Heat"]);
  });
});

describe("a resource not known and the processes that draw on it", () => {
  /* The charge is not known from the start, because the antenna's state is not. */
  const antenna = {
    switches: [{ id: "antenna", partId: PROBE, label: "Antenna" }],
    resources: [
      {
        partId: PROBE,
        resource: "ElectricCharge",
        perSecond: -1,
        switch: "antenna",
      },
    ],
  };
  const unknownAfter = (model: PredictionModel) => {
    const r = new ModelRun([model], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    r.advance(live, step({ t: 0 }), 0);
    r.advance(live, step({ t: 10 }), 10);
    return r
      .unknown()
      .map((u) => u.resource)
      .sort();
  };

  it("leaves what a process makes known while the process is switched off", () => {
    expect(
      unknownAfter({
        id: "test.off",
        switches: [
          ...antenna.switches,
          { id: "sensor", partId: PROBE, label: "Sensor", initially: false },
        ],
        resources: antenna.resources,
        stores: [{ resource: "Data", capacity: 10 }],
        processes: [
          {
            partId: PROBE,
            inputs: { ElectricCharge: 1 },
            outputs: { Data: 1 },
            switch: "sensor",
          },
        ],
      }),
    ).toEqual(["ElectricCharge"]);
  });

  it("leaves what a process makes known while its gate does not hold", () => {
    expect(
      unknownAfter({
        id: "test.elsewhere",
        ...antenna,
        stores: [{ resource: "Data", capacity: 10 }],
        gates: [{ id: "far", label: "Sensor", anyOf: [{ bodyIn: ["Eeloo"] }] }],
        processes: [
          {
            partId: PROBE,
            inputs: { ElectricCharge: 1 },
            outputs: { Data: 1 },
            gate: "far",
          },
        ],
      }),
    ).toEqual(["ElectricCharge"]);
  });

  it("loses track of what a running process makes", () => {
    expect(
      unknownAfter({
        id: "test.on",
        ...antenna,
        stores: [{ resource: "Data", capacity: 10 }],
        processes: [
          {
            partId: PROBE,
            inputs: { ElectricCharge: 1 },
            outputs: { Data: 1 },
          },
        ],
      }),
    ).toEqual(["Data", "ElectricCharge"]);
  });
});

describe("a pilot and the craft's devices", () => {
  const lamp = (initially: boolean): PredictionModel => ({
    id: "test.lamp",
    switches: [
      {
        id: "lamp",
        partId: PROBE,
        label: "Floodlight",
        initially,
        actions: [{ label: "Lamp Off", sets: "off" }],
      },
    ],
  });
  /* Flies the plan's own pilot, adding `extra` to its command at the first step at or after 10 s, and keeps what the pilot reads of the lamp after it. */
  const flyWith = async (
    model: PredictionModel,
    extra: Partial<PilotCommand>,
  ) => {
    const i = input(model);
    const inner = planPilot(i.body, i.system);
    const read: { t: number; on: boolean | undefined; has: boolean }[] = [];
    let sent = false;
    const pilot: Pilot = {
      ...inner,
      begin(...args) {
        const run = inner.begin(...args);
        return new Proxy(run, {
          get(target, key) {
            if (key !== "step") {
              const v = Reflect.get(target, key);
              return typeof v === "function" ? v.bind(target) : v;
            }
            return (s: PilotState) => {
              const lit = s.devices?.find((d) => d.id === "lamp");
              read.push({ t: s.t, on: lit?.on, has: lit !== undefined });
              const c = target.step(s) as PilotCommand;
              if (sent || s.t < 10) return c;
              sent = true;
              return { ...c, ...extra };
            };
          },
        });
      },
    };
    await simulate(i, { aero: stockAero, pilot, paths: keplerPaths });
    return { before: read.find((r) => r.t < 10), after: read.at(-1) };
  };

  it("reads each device as predicted", async () => {
    const { before } = await flyWith(lamp(true), {});
    expect(before).toMatchObject({ has: true, on: true });
  });

  it("changes a device through a part action by its label", async () => {
    const { after } = await flyWith(lamp(true), {
      partActions: [{ partId: PROBE, label: "Lamp Off" }],
    });
    expect(after).toMatchObject({ has: true, on: false });
  });

  it("holds a device a pilot marks unknown as not known, never as off", async () => {
    const { after } = await flyWith(lamp(true), { unknown: ["lamp"] });
    expect(after?.has).toBe(true);
    expect(after?.on).toBeUndefined();
  });
});

describe("a run that loses control in a coast", () => {
  const withWait = (model: PredictionModel): PredictionInput => ({
    ...input(model),
    plan: {
      steps: [
        ...toOrbit,
        {
          id: "wait",
          kind: "wait",
          inputs: { duration: value("s", 7_200) },
        },
      ],
    },
  });

  it("coasts to the end of the flight in a few legs, without asking the pilot, and does not step through it", async () => {
    /* About 1 500 s of charge: the craft is in orbit and into its wait when it is gone. */
    const lost = await fly(
      withWait({
        ...outOfPower(-CHARGE / 1_500, ["no-control"]),
        conditions: [
          {
            id: "flat",
            resource: "ElectricCharge",
            atOrBelow: 0,
            effects: ["no-control"],
            mark: "Out of power",
          },
        ],
      }),
    );
    const marks = lost.events.map((e) => e.text);
    expect(marks).toContain("Out of power");
    /* The path is a point every few seconds at the finest, not every step of a 72 hour coast. */
    expect(lost.track.length).toBeLessThan(40_000);
    expect(lost.outcome.t).toBeGreaterThan(10_000);
  });
});

describe("an action group fired in a flight", () => {
  const lamp: PredictionModel = {
    id: "test.lamp-groups",
    switches: [
      {
        id: "lamp",
        partId: PROBE,
        label: "Floodlight",
        initially: true,
        actions: [
          { label: "Toggle Light", sets: "toggle", followsGroup: true },
          { label: "Turn Light Off", sets: "off" },
          { label: "Toggle Converter", sets: "toggle" },
        ],
      },
    ],
  };
  const withActions = (
    actions: { label: string; mask: number }[],
  ): ModelRun => {
    const parts = munCraft().craft.parts.map((p) =>
      p.id === PROBE ? { ...p, actions } : p,
    );
    return new ModelRun([lamp], parts, undefined);
  };

  it("sets a device that follows its group to the state the group takes, which starts off, so a light already on stays on until the group is fired again", () => {
    const run = withActions([{ label: "Toggle Light", mask: 128 }]);
    run.fireGroup(1);
    /* The group turns on, so the light follows it on: it was already on. */
    expect(run.devices.state("lamp")).toBe(true);
    run.fireGroup(1);
    expect(run.devices.state("lamp")).toBe(false);
    run.fireGroup(1);
    expect(run.devices.state("lamp")).toBe(true);
  });

  it("reports each device a group reaches that has stopped itself, with the words for why", () => {
    const scanner: PredictionModel = {
      id: "scanner-model",
      stores: [{ resource: "drive", capacity: 10 }],
      switches: [
        {
          id: "scanner",
          partId: PROBE,
          label: "Radar scanner",
          initially: true,
          actions: [{ label: "Stop", sets: "off" }],
          stopsWhenFull: { resource: "drive" },
          stopsBecause: { full: "drives full" },
        },
      ],
    };
    const parts = munCraft().craft.parts.map((p) =>
      p.id === PROBE ? { ...p, actions: [{ label: "Stop", mask: 128 }] } : p,
    );
    expect(new ModelRun([scanner], parts, undefined).fireGroup(1)).toEqual([]);
    const run = new ModelRun([scanner], parts, undefined);
    run.devices.applyFullness("scanner", 10, 10);
    expect(run.fireGroup(2)).toEqual([]);
    expect(run.fireGroup(1)).toEqual([
      { id: "scanner", label: "Radar scanner", because: "drives full" },
    ]);
  });

  it("reads the bit of the group in the mask, and leaves a group the part is not bound to alone", () => {
    const run = withActions([{ label: "Turn Light Off", mask: 256 }]);
    run.fireGroup(1);
    expect(run.devices.state("lamp")).toBe(true);
    run.fireGroup(2);
    expect(run.devices.state("lamp")).toBe(false);
  });

  it("flips a device whose action ignores the group, whatever the group says", () => {
    const run = withActions([{ label: "Toggle Converter", mask: 128 }]);
    run.fireGroup(1);
    expect(run.devices.state("lamp")).toBe(false);
    run.fireGroup(1);
    expect(run.devices.state("lamp")).toBe(true);
  });

  it("leaves the devices of a part not known when an action bound to the group is one it cannot read the effect of", () => {
    const run = withActions([
      { label: "Toggle Autostrut Of Something", mask: 128 },
    ]);
    run.fireGroup(1);
    expect(run.devices.state("lamp")).toBeUndefined();
  });

  it("applies the part actions a model names for a group beside the craft's own bindings, so a group past the mask is not left unknown", () => {
    const named: PredictionModel = {
      ...lamp,
      groupActions: [{ group: 11, partId: PROBE, label: "Turn Light Off" }],
    };
    const run = new ModelRun([named], munCraft().craft.parts, undefined);
    expect(run.devices.state("lamp")).toBe(true);
    run.fireGroup(11);
    expect(run.devices.state("lamp")).toBe(false);
    /* A group no model names actions for stays unknown. */
    run.fireGroup(12);
    expect(run.devices.state("lamp")).toBeUndefined();
  });

  it("sets a group to a state, firing it only when it is not already there", () => {
    const run = withActions([{ label: "Toggle Light", mask: 128 }]);
    run.setGroup(1, false);
    expect(run.groupsNowOn()).toEqual([]);
    run.setGroup(1, true);
    expect(run.groupsNowOn()).toEqual([1]);
    run.setGroup(1, true);
    expect(run.groupsNowOn()).toEqual([1]);
    run.setGroup(1, false);
    expect(run.groupsNowOn()).toEqual([]);
  });

  it("sends an action that follows its group, bound in a mod's group, to the opposite of its own activated state, and leaves the device not known where that is not given", () => {
    const named = (activated?: boolean): PredictionModel => ({
      ...lamp,
      groupActions: [
        {
          group: 11,
          partId: PROBE,
          label: "Toggle Light",
          ...(activated === undefined ? {} : { activated }),
        },
      ],
    });
    /* The light is on, but the mod's group says the action is not activated: the group turns it on, so the light stays on, where a flip would turn it off. */
    const run = new ModelRun([named(false)], munCraft().craft.parts, undefined);
    expect(run.devices.state("lamp")).toBe(true);
    run.fireGroup(11);
    expect(run.devices.state("lamp")).toBe(true);
    /* Fired again, the action is now activated, so it goes off. */
    run.fireGroup(11);
    expect(run.devices.state("lamp")).toBe(false);
    /* Not given, the device is not known. */
    const unsaid = new ModelRun([named()], munCraft().craft.parts, undefined);
    unsaid.fireGroup(11);
    expect(unsaid.devices.state("lamp")).toBeUndefined();
  });

  it("keeps each group's state and reports the groups that are on", () => {
    const run = withActions([{ label: "Toggle Light", mask: 128 }]);
    expect(run.groupsNowOn()).toEqual([]);
    run.fireGroup(1);
    expect(run.groupsNowOn()).toEqual([1]);
    run.fireGroup(2);
    run.fireGroup(1);
    expect(run.groupsNowOn()).toEqual([2]);
  });

  it("leaves every device not known for a group the game's mask does not hold", () => {
    const run = withActions([{ label: "Turn Light Off", mask: 128 }]);
    run.fireGroup(11);
    expect(run.devices.state("lamp")).toBeUndefined();
  });
});

describe("a consequence that builds", () => {
  const CHARGE = "ElectricCharge";
  const LOST = "Crew lost";
  const ORBIT = 2_000;
  const startingCharge = () => new LiveCraft(munCraft().craft).amountOf(CHARGE);

  /** Sunlit for the first half of each orbit. The draw empties the craft 500 s into the shadow and the panel more than covers it in the light. */
  const eclipsing = (
    followedBy: PredictionCondition["followedBy"],
  ): PredictionModel => {
    const draw = startingCharge() / 500;
    return {
      id: "eclipse",
      resources: [
        { partId: PROBE, resource: CHARGE, perSecond: -draw },
        {
          partId: PROBE,
          resource: CHARGE,
          perSecond: draw * 3,
          when: { kind: "sunlit" },
        },
      ],
      conditions: [
        {
          id: "flat",
          resource: CHARGE,
          atOrBelow: 0,
          effects: [],
          followedBy,
        },
      ],
    };
  };
  const flownWith = new WeakMap<ModelRun, LiveCraft>();
  const flyOrbits = (
    model: PredictionModel,
    until: number,
    over: (t: number) => Partial<ModelStep> = () => ({}),
  ) => {
    const run = new ModelRun([model], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    flownWith.set(run, live);
    for (let t = 0; t <= until; t++)
      run.advance(
        live,
        step({
          t,
          star: { ...SUN_UP, shadowed: t % ORBIT >= ORBIT / 2 },
          ...over(t),
        }),
        t === 0 ? 0 : 1,
      );
    return run;
  };
  const lostAt = (run: ModelRun) => run.events.find((e) => e.text === LOST)?.t;

  it("carries across eclipses and arrives where the game's rule puts it", () => {
    const run = flyOrbits(
      eclipsing({
        afterSeconds: 520,
        mark: LOST,
        recoversPerSecond: 0.002,
      }),
      6_000,
    );
    /* 500 s flat in the first shadow leaves 500/520. It decays for the 1500 s to the next flat spell, and the rest takes (1 - 0.0479) * 520 = 495 s. */
    const left = (500 / 520) * Math.exp(-0.002 * 1_500);
    const expected = 3_500 + (1 - left) * 520;
    expect(lostAt(run)).toBeGreaterThan(expected - 3);
    expect(lostAt(run)).toBeLessThan(expected + 3);
    expect(run.events.filter((e) => e.text === LOST)).toHaveLength(1);
  });

  it("starts from the share already built", () => {
    /* The first flat spell begins at 1500 s, with half of 520 s already built. */
    const at = lostAt(
      flyOrbits(
        eclipsing({
          afterSeconds: 520,
          mark: LOST,
          startsAt: 0.5,
          recoversPerSecond: 0,
        }),
        1_999,
      ),
    );
    expect(at).toBeGreaterThan(1_758);
    expect(at).toBeLessThan(1_762);
  });

  it("marks each level it rises through on the way, and again after it has fallen below", () => {
    const run = flyOrbits(
      eclipsing({
        afterSeconds: 520,
        mark: LOST,
        recoversPerSecond: 0.01,
        marks: [
          { at: 0.33, mark: "Warning" },
          { at: 0.66, mark: "Danger" },
        ],
      }),
      4_000,
    );
    const at = (text: string) =>
      run.events.filter((e) => e.text === text).map((e) => e.t);
    /* 520 s to arrive from 1500 s: 0.33 of it is 172 s in and 0.66 is 343 s in, and the first spell's 500 s stops short of the arrival. */
    expect(at("Warning")[0]).toBeGreaterThan(1_670);
    expect(at("Warning")[0]).toBeLessThan(1_674);
    expect(at("Danger")[0]).toBeGreaterThan(1_841);
    expect(at("Danger")[0]).toBeLessThan(1_845);
    /* It recovers to nothing in the sunlit half, so the second spell marks both again. */
    expect(at("Warning")).toHaveLength(2);
    expect(at("Danger")).toHaveLength(2);
  });

  describe("a life-support mod's recovery by the step of the game's clock", () => {
    const k = 0.002;
    const stepped = (gameStepSeconds?: number) =>
      flyOrbits(
        eclipsing({ afterSeconds: 520, mark: LOST, recoversPerStep: k }),
        4_100,
        () => (gameStepSeconds === undefined ? {} : { gameStepSeconds }),
      );
    /* The first spell leaves 500/520 at 2000 s, which the 1500 s of sunlight then relaxes by the game's rule, one factor per step. */
    const arrivalFor = (s: number) => {
      const kept = (1 / (1 + k * s)) ** (1_500 / s);
      return 3_500 + (1 - (500 / 520) * kept) * 520;
    };

    it("arrives where a port of the game's step puts it, for the step the plan names", () => {
      for (const s of [1, 100]) {
        const at = lostAt(stepped(s));
        expect(at).toBeGreaterThan(arrivalFor(s) - 3);
        expect(at).toBeLessThan(arrivalFor(s) + 3);
      }
    });

    it("keeps more where the step is larger, as the game does on rails", () => {
      expect(arrivalFor(100)).toBeLessThan(arrivalFor(1));
      expect(lostAt(stepped(100)) ?? 0).toBeLessThan(lostAt(stepped(1)) ?? 0);
    });

    it("gives the earliest and latest time where the step is not named", () => {
      const run = stepped();
      const event = run.events.find((e) => e.text === LOST);
      expect(event?.t).toBeGreaterThan(arrivalFor(2_000) - 3);
      expect(event?.t).toBeLessThan(arrivalFor(2_000) + 3);
      expect(event?.latestT).toBeGreaterThan(arrivalFor(0.02) - 3);
      expect(event?.latestT).toBeLessThan(arrivalFor(0.02) + 3);
    });

    it("carries the range into the projection past the end of the flight, each bound at its own relaxation", () => {
      /* The flight ends in the second shadow with the first spell's 500/520 still relaxing, and the next flat spell is projected from the falling charge. */
      const run = stepped();
      const base = eclipsing({
        afterSeconds: 520,
        mark: LOST,
        recoversPerStep: k,
      });
      const ended = flyOrbits(
        {
          ...base,
          conditions: (base.conditions ?? []).map((c) => ({
            ...c,
            mark: "Flat",
          })),
        },
        3_100,
      );
      carryOn(
        ended,
        flownWith.get(ended) as LiveCraft,
        3_100,
        (t) => ({ star: { ...SUN_UP, shadowed: t % ORBIT >= ORBIT / 2 } }),
        1,
      );
      const projected = ended.events.find((e) => e.text === LOST);
      expect(run.events.length).toBeGreaterThan(0);
      expect(projected?.projected).toBeUndefined();
      expect(projected?.latestT).toBeDefined();
      /* The charge runs out at 3500 s, so the bounds are the ones of the run that flew on. */
      expect(projected?.t).toBeGreaterThan(arrivalFor(2_000) - 15);
      expect(projected?.t).toBeLessThan(arrivalFor(2_000) + 15);
      expect(projected?.latestT).toBeGreaterThan(arrivalFor(0.02) - 15);
      expect(projected?.latestT).toBeLessThan(arrivalFor(0.02) + 15);
    });

    it("recovers a rule that fires once per interval no finer than the interval", () => {
      /* With a 100 s interval the 1 s step recovers as a 100 s step, so it keeps what the 100 s step keeps. */
      const run = flyOrbits(
        eclipsing({
          afterSeconds: 520,
          mark: LOST,
          recoversPerStep: k,
          recoveryStepAtLeast: 100,
        }),
        4_100,
        () => ({ gameStepSeconds: 1 }),
      );
      const at = lostAt(run);
      expect(at).toBeGreaterThan(arrivalFor(100) - 3);
      expect(at).toBeLessThan(arrivalFor(100) + 3);
    });

    it("gives one time and no range where the step is named", () => {
      expect(
        stepped(1).events.find((e) => e.text === LOST)?.latestT,
      ).toBeUndefined();
    });
  });

  it("colours the marks on the way as cautions and the arrival as the consequence says, a failure where it says nothing", () => {
    const events = (tone?: "caution" | "no-go") =>
      flyOrbits(
        eclipsing({
          afterSeconds: 520,
          mark: LOST,
          recoversPerSecond: 0.01,
          marks: [
            { at: 0.33, mark: "Rising" },
            { at: 0.66, mark: "Danger", tone: "no-go" },
          ],
          ...(tone ? { tone } : {}),
        }),
        2_100,
      ).events;
    const toneOf = (all: ReturnType<typeof events>, text: string) =>
      all.find((e) => e.text === text)?.tone;
    expect(toneOf(events(), "Rising")).toBe("caution");
    expect(toneOf(events(), "Danger")).toBe("no-go");
    /* The first spell stops at 500 of 520 s, so a longer flight with the arrival is the second one. */
    const long = flyOrbits(
      eclipsing({ afterSeconds: 300, mark: LOST, tone: "caution" }),
      2_100,
    ).events;
    expect(toneOf(long, LOST)).toBe("caution");
    const plain = flyOrbits(
      eclipsing({ afterSeconds: 300, mark: LOST, startsAt: 0 }),
      2_100,
    ).events;
    expect(plain.find((e) => e.text === LOST)?.tone).toBeUndefined();
  });

  it("never arrives on the same craft when the time resets at each sunrise", () => {
    const run = flyOrbits(eclipsing({ afterSeconds: 520, mark: LOST }), 6_000);
    expect(lostAt(run)).toBeUndefined();
  });

  it("builds in proportion to its factor, and not at all while it comes to 0", () => {
    const scaled = (temperature: number) =>
      flyOrbits(
        eclipsing({
          afterSeconds: 10_000,
          mark: LOST,
          recoversPerSecond: 0.002,
          scaledBy: [
            { kind: "temperature-difference", survival: 295, range: 5 },
          ],
        }),
        1_990,
        () => ({ temperature }),
      );
    /* 25 K outside the band makes 10,000 s into 400 s, from the start of the flat spell at 1500 s. */
    const at = lostAt(scaled(325));
    expect(at).toBeGreaterThan(1_897);
    expect(at).toBeLessThan(1_903);
    expect(lostAt(scaled(298))).toBeUndefined();
  });

  it("claims nothing once the temperature it scales by is not known while it builds", () => {
    const run = flyOrbits(
      eclipsing({
        afterSeconds: 10_000,
        mark: LOST,
        recoversPerSecond: 0.002,
        scaledBy: [{ kind: "temperature-difference", survival: 295, range: 5 }],
      }),
      6_000,
      (t) => (t < 1_700 ? { temperature: 325 } : { temperature: undefined }),
    );
    expect(lostAt(run)).toBeUndefined();
    expect(run.unknownConsequences()).toEqual(["flat"]);
    expect(run.events.some((e) => e.text.startsWith(LOST))).toBe(false);
  });

  it("claims nothing once the charge it rests on is not known", () => {
    const base = eclipsing({
      afterSeconds: 520,
      mark: LOST,
      recoversPerSecond: 0.002,
    });
    const run = flyOrbits(
      {
        ...base,
        switches: [{ id: "unsure", partId: PROBE, label: "Unsure" }],
        resources: [
          ...(base.resources ?? []),
          {
            partId: PROBE,
            resource: CHARGE,
            perSecond: -0.001,
            switch: "unsure",
          },
        ],
      },
      6_000,
    );
    expect(lostAt(run)).toBeUndefined();
    expect(run.unknownConsequences()).toEqual(["flat"]);
  });

  it("holds a condition only from its lower level up, for a resource that harms as it builds", () => {
    const held = startingCharge();
    const model: PredictionModel = {
      id: "waste",
      resources: [{ partId: PROBE, resource: CHARGE, perSecond: -held / 100 }],
      conditions: [
        {
          id: "high",
          resource: CHARGE,
          atOrBelow: held,
          atOrAbove: held / 2,
          effects: [],
          mark: "High",
          restoredMark: "Clear",
        },
      ],
    };
    const run = new ModelRun([model], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    for (let t = 0; t <= 100; t++)
      run.advance(live, step({ t }), t === 0 ? 0 : 1);
    expect(run.events.find((e) => e.text === "High")?.t).toBe(0);
    const clear = run.events.find((e) => e.text === "Clear")?.t ?? 0;
    expect(clear).toBeGreaterThan(49);
    expect(clear).toBeLessThan(52);
  });
});

describe("a device that stops itself when the craft runs short", () => {
  const CHARGE = "ElectricCharge";
  const full = () => new LiveCraft(munCraft().craft).amountOf(CHARGE);
  const capacity = () => new LiveCraft(munCraft().craft).capacityOf(CHARGE);
  /** A scanner that empties the craft in 100 s, beside a panel that refills a quarter of it in 50 s while it is stopped. */
  const model = (initially: boolean | undefined = true): PredictionModel => ({
    id: "scanner",
    switches: [
      {
        id: "scanner",
        partId: PROBE,
        label: "Scanner",
        ...(initially === undefined ? {} : { initially }),
        stopsWhenShort: {
          resource: CHARGE,
          stopsAtOrBelow: 0,
          restartsAtShare: 0.25,
        },
      },
    ],
    resources: [
      {
        partId: PROBE,
        resource: CHARGE,
        perSecond: -(full() / 100) - (capacity() * 0.25) / 50,
        switch: "scanner",
      },
      {
        partId: PROBE,
        resource: CHARGE,
        perSecond: (capacity() * 0.25) / 50,
      },
    ],
  });
  const fly = (
    m: PredictionModel,
    until: number,
    at?: (run: ModelRun, t: number) => void,
  ) => {
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    const states: { t: number; on: boolean | undefined }[] = [];
    for (let t = 0; t <= until; t++) {
      at?.(run, t);
      run.advance(live, step({ t }), t === 0 ? 0 : 1);
      states.push({ t, on: run.devices.state("scanner") });
    }
    return { run, live, states };
  };
  const switches = (states: { t: number; on: boolean | undefined }[]) =>
    states.flatMap((s, i) =>
      i > 0 && states[i - 1].on !== s.on ? [{ t: s.t, on: s.on }] : [],
    );

  it("stops once the charge is gone and starts again at a quarter of the capacity", () => {
    const { states, run } = fly(model(), 400);
    const changes = switches(states);
    expect(changes[0].on).toBe(false);
    expect(changes[0].t).toBeGreaterThanOrEqual(99);
    expect(changes[0].t).toBeLessThanOrEqual(101);
    expect(changes[1].on).toBe(true);
    expect(changes[1].t - changes[0].t).toBeGreaterThanOrEqual(49);
    expect(changes[1].t - changes[0].t).toBeLessThanOrEqual(51);
    expect(changes.length).toBeGreaterThan(3);
    expect(run.unknown()).toEqual([]);
  });

  it("does not hear a stop while it is stopped for want of charge, and starts again when the charge is back, as the game's own scanner does", () => {
    const { states } = fly(model(), 400, (run, t) => {
      /* The scanner stops itself at about 100 s and would start again at about 150 s. */
      if (t === 120) run.devices.set("scanner", false);
    });
    const changes = switches(states);
    expect(changes[0].on).toBe(false);
    expect(changes[1].on).toBe(true);
    expect(changes[1].t - changes[0].t).toBeGreaterThanOrEqual(49);
    expect(changes[1].t - changes[0].t).toBeLessThanOrEqual(51);
  });

  it("stays off after a stop that came while it was running", () => {
    const { states } = fly(model(), 400, (run, t) => {
      if (t === 50) run.devices.set("scanner", false);
    });
    expect(states.find((s) => s.t === 51)?.on).toBe(false);
    expect(states.every((s) => s.t <= 50 || s.on === false)).toBe(true);
  });

  it("records the stretches it was on, with the stop for want of charge ending one and the restart beginning the next", () => {
    const { run, states } = fly(model(), 400);
    const changes = switches(states);
    const [device] = run.deviceRuns(400);
    expect(device.id).toBe("scanner");
    expect(device.unknownFrom).toBeUndefined();
    /* On from the start to the stop, then from the restart to the next stop. */
    expect(device.on[0].from).toBe(0);
    expect(device.on[0].to).toBeCloseTo(changes[0].t, 0);
    expect(device.on[1].from).toBeCloseTo(changes[1].t, 0);
    expect(device.on.length).toBeGreaterThan(2);
    for (const [i, span] of device.on.entries())
      if (i > 0) expect(span.from).toBeGreaterThan(device.on[i - 1].to);
  });

  it("records no stretch after the run second its state is not known, and says from when", () => {
    const m = model();
    const { run } = fly(
      {
        ...m,
        switches: [
          ...(m.switches ?? []),
          { id: "unsure", partId: PROBE, label: "Unsure" },
        ],
        resources: [
          ...(m.resources ?? []),
          {
            partId: PROBE,
            resource: CHARGE,
            perSecond: -0.001,
            switch: "unsure",
          },
        ],
      },
      50,
    );
    const scanner = run.deviceRuns(50).find((d) => d.id === "scanner");
    expect(scanner?.unknownFrom).toBeDefined();
    for (const span of scanner?.on ?? [])
      expect(span.to).toBeLessThanOrEqual(scanner?.unknownFrom ?? 0);
  });

  it("does not start on a start that comes while it is stopped for want of charge, before the charge is back", () => {
    const { states } = fly(model(), 400, (run, t) => {
      if (t === 110) run.devices.set("scanner", true);
    });
    expect(states.find((s) => s.t === 111)?.on).toBe(false);
    expect(states.find((s) => s.t === 140)?.on).toBe(false);
  });

  it("is not known once the charge it watches is not known", () => {
    const m = model();
    const { states, run } = fly(
      {
        ...m,
        switches: [
          ...(m.switches ?? []),
          { id: "unsure", partId: PROBE, label: "Unsure" },
        ],
        resources: [
          ...(m.resources ?? []),
          {
            partId: PROBE,
            resource: CHARGE,
            perSecond: -0.001,
            switch: "unsure",
          },
        ],
      },
      50,
    );
    expect(states[states.length - 1].on).toBeUndefined();
    expect(run.unknown().map((u) => u.resource)).toContain(CHARGE);
  });
});

describe("panels that follow the star's flux", () => {
  const panelled = (panelFlux?: { referenceDistance: number }) => {
    const m: PredictionModel = {
      id: "panel",
      resources: [
        {
          partId: PROBE,
          resource: "ElectricCharge",
          perSecond: 1,
          when: { kind: "sunlit" },
          panel: {
            shape: "flat",
            tracking: true,
            normal: [0, 0, 1],
            distanceCurve: [
              { x: 0, y: 3 },
              { x: 1e12, y: 3 },
            ],
          },
        },
      ],
      ...(panelFlux ? { panelFlux } : {}),
    };
    const run = new ModelRun([m], munCraft().craft.parts, undefined, true);
    const live = new LiveCraft(munCraft().craft);
    run.advance(live, step({ star: { ...SUN_UP, distance: 2e10 } }), 0, true);
    return run.series[0]?.parts[PROBE]?.ElectricCharge;
  };

  it("makes the rating times the inverse square of the distance, in place of the panel's curve", () => {
    expect(panelled({ referenceDistance: 1e10 })).toBeCloseTo(0.25, 9);
  });

  it("leaves each panel to its own curve when no model says otherwise", () => {
    expect(panelled()).toBeCloseTo(3, 9);
  });
});

describe("the gap for a device nothing is charged to", () => {
  const device = {
    id: "device:1:Scanner:0",
    partId: "1",
    label: "R-EO-1 Radar Antenna",
    initially: true,
  };
  const gating = (partId: string): PredictionModel => ({
    id: "test.draw",
    resources: [
      {
        partId,
        resource: "ElectricCharge",
        perSecond: -1,
        switch: "device:1:Scanner:0",
      },
    ],
  });

  it("is raised when no model gates a rate on the device", () => {
    expect(
      modelGaps([{ id: "a", switches: [device] }]).map((g) => g.label),
    ).toEqual([
      "R-EO-1 Radar Antenna declares no charge draw, so it is not charged",
    ]);
  });

  it("is not raised when any model, either one, gates a rate on it", () => {
    expect(modelGaps([{ id: "a", switches: [device] }, gating("1")])).toEqual(
      [],
    );
    expect(modelGaps([gating("1"), { id: "a", switches: [device] }])).toEqual(
      [],
    );
  });
});

describe("a gap another model settles", () => {
  const stock: PredictionModel = {
    id: "stock.electric",
    gaps: [
      {
        id: "transmission-draw",
        label: "Antennas draw no charge, as nothing is sent",
      },
      { id: "star-unknown", label: "The star's place is not known" },
    ],
  };

  it("is left out while the model that settles it is in force, whichever order they come in", () => {
    const settler: PredictionModel = {
      id: "mod.antennas",
      settles: ["transmission-draw"],
    };
    expect(modelGaps([stock, settler]).map((g) => g.id)).toEqual([
      "star-unknown",
    ]);
    expect(modelGaps([settler, stock]).map((g) => g.id)).toEqual([
      "star-unknown",
    ]);
  });

  it("stays where no model settles it, or where the model that would is replaced", () => {
    expect(modelGaps([stock]).map((g) => g.id)).toEqual([
      "transmission-draw",
      "star-unknown",
    ]);
    const settler: PredictionModel = {
      id: "mod.antennas",
      settles: ["transmission-draw"],
    };
    const replacer: PredictionModel = {
      id: "mod.other",
      replaces: ["mod.antennas"],
    };
    expect(modelGaps([stock, settler, replacer]).map((g) => g.id)).toEqual([
      "transmission-draw",
      "star-unknown",
    ]);
  });
});

describe("a rate held to a ceiling", () => {
  const made = (upTo?: number) => {
    const m: PredictionModel = {
      id: "lamp",
      resources: [
        {
          partId: PROBE,
          resource: "ElectricCharge",
          perSecond: 3,
          when: { kind: "sunlit" },
          ...(upTo === undefined ? {} : { upTo }),
        },
      ],
    };
    const run = new ModelRun([m], munCraft().craft.parts, undefined, true);
    const live = new LiveCraft(munCraft().craft);
    run.advance(live, step({ star: { ...SUN_UP, light: 2 } }), 0, true);
    return run.series[0]?.parts[PROBE]?.ElectricCharge;
  };

  it("runs at its scaled rate up to the ceiling and no further", () => {
    expect(made(4)).toBeCloseTo(4, 9);
    expect(made(10)).toBeCloseTo(6, 9);
  });

  it("is unbounded without one", () => {
    expect(made()).toBeCloseTo(6, 9);
  });
});

describe("a process not known under some conditions", () => {
  const drill = (initially: boolean): PredictionModel => ({
    id: "drill",
    switches: [{ id: "drill", partId: PROBE, label: "Drill", initially }],
    processes: [
      {
        partId: PROBE,
        inputs: { ElectricCharge: 0.1 },
        outputs: {},
        factors: [{ kind: "landed" }],
        notKnownWhile: [{ kind: "landed" }],
        switch: "drill",
      },
    ],
  });
  const fly = (m: PredictionModel, landedFrom: number) => {
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    for (let t = 0; t <= 100; t++)
      run.advance(live, step({ t, landed: t >= landedFrom }), t === 0 ? 0 : 1);
    return run.unknown();
  };

  it("is known while its conditions do not hold, and not known from the first step they do", () => {
    expect(fly(drill(true), 1_000)).toEqual([]);
    expect(fly(drill(true), 50)).toEqual([
      { resource: "ElectricCharge", from: 50 },
    ]);
  });

  it("stays known when it is off, wherever the craft is", () => {
    expect(fly(drill(false), 50)).toEqual([]);
  });

  it("is not known wherever it runs when it names no conditions", () => {
    const always: PredictionModel = {
      ...drill(true),
      processes: [
        {
          ...(drill(true).processes?.[0] as PredictionProcess),
          factors: [],
          notKnownWhile: [],
        },
      ],
    };
    expect(fly(always, 1_000)).toEqual([
      { resource: "ElectricCharge", from: 0 },
    ]);
  });
});

describe("a device that draws while it changes", () => {
  const gear: PredictionModel = {
    id: "gear",
    switches: [
      {
        id: "gear",
        partId: PROBE,
        label: "Gear",
        initially: false,
        whileChanging: {
          resource: "ElectricCharge",
          perSecond: -2,
          seconds: 3,
        },
      },
    ],
  };
  const fly = (changes: Record<number, boolean>) => {
    const run = new ModelRun([gear], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    const start = live.amountOf("ElectricCharge");
    for (let t = 0; t <= 60; t++) {
      if (changes[t] !== undefined) run.devices.set("gear", changes[t]);
      run.advance(live, step({ t }), t === 0 ? 0 : 1);
    }
    return start - live.amountOf("ElectricCharge");
  };

  it("draws its rate for its seconds after each change, and nothing otherwise", () => {
    expect(fly({})).toBeCloseTo(0, 9);
    expect(fly({ 10: true })).toBeCloseTo(6, 9);
    expect(fly({ 10: true, 30: false })).toBeCloseTo(12, 9);
  });

  it("draws nothing for a set that leaves it as it was", () => {
    expect(fly({ 10: false })).toBeCloseTo(0, 9);
  });
});

describe("a process gated by more than one device", () => {
  const drill = (running?: boolean, deployed?: boolean): PredictionModel => ({
    id: "drill",
    switches: [
      {
        id: "running",
        partId: PROBE,
        label: "Running",
        ...(running === undefined ? {} : { initially: running }),
      },
      {
        id: "deployed",
        partId: PROBE,
        label: "Deployed",
        ...(deployed === undefined ? {} : { initially: deployed }),
      },
    ],
    processes: [
      {
        partId: PROBE,
        inputs: { ElectricCharge: 0.5 },
        outputs: {},
        switch: "running",
        alsoSwitches: ["deployed"],
      },
    ],
  });
  const fly = (m: PredictionModel) => {
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    const start = live.amountOf("ElectricCharge");
    for (let t = 0; t <= 10; t++)
      run.advance(live, step({ t }), t === 0 ? 0 : 1);
    return {
      used: start - live.amountOf("ElectricCharge"),
      unknown: run.unknown(),
    };
  };

  it("runs only while every device is on", () => {
    expect(fly(drill(true, true)).used).toBeCloseTo(5, 9);
    expect(fly(drill(true, false)).used).toBeCloseTo(0, 9);
    expect(fly(drill(false, true)).used).toBeCloseTo(0, 9);
  });

  it("is not known while any of its devices is not known", () => {
    expect(fly(drill(true, undefined)).unknown.map((u) => u.resource)).toEqual([
      "ElectricCharge",
    ]);
  });
});

describe("a rate under a gate", () => {
  const gated = (
    anyOf: PredictionModel["gates"] extends readonly (infer G)[] | undefined
      ? G extends { anyOf: infer A }
        ? A
        : never
      : never,
  ): PredictionModel => ({
    id: "experiment",
    gates: [{ id: "situation", label: "Experiment", anyOf }],
    resources: [
      {
        partId: PROBE,
        resource: "ElectricCharge",
        perSecond: -1,
        gate: "situation",
      },
    ],
  });
  const fly = (m: PredictionModel, over: Partial<ModelStep> = {}) => {
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    const start = live.amountOf("ElectricCharge");
    for (let t = 0; t <= 10; t++)
      run.advance(
        live,
        step({ t, star: SUN_UP, atmosphereDepth: 70_000, ...over }),
        t === 0 ? 0 : 1,
      );
    return {
      used: start - live.amountOf("ElectricCharge"),
      unknown: run.unknown().map((u) => u.resource),
    };
  };

  it("runs while every fact of a situation holds, and not otherwise", () => {
    const low = gated([
      { bodyIn: ["Kerbin"], altitudeMax: 250_000, sunlit: true },
    ]);
    expect(fly(low).used).toBeCloseTo(10, 9);
    expect(fly(low, { altitude: 300_000 }).used).toBeCloseTo(0, 9);
    expect(fly(low, { body: "Mun" }).used).toBeCloseTo(0, 9);
    expect(fly(low, { star: { ...SUN_UP, shadowed: true } }).used).toBeCloseTo(
      0,
      9,
    );
  });

  it("runs while any one of its situations holds", () => {
    const either = gated([{ landed: true }, { inAtmosphere: false }]);
    expect(fly(either).used).toBeCloseTo(10, 9);
    expect(fly(either, { altitude: 50_000 }).used).toBeCloseTo(0, 9);
  });

  it("is not known where a fact it needs is not known, and known where a fact it does not need is missing", () => {
    const cold = gated([{ temperatureMax: 200 }]);
    expect(fly(cold).unknown).toEqual(["ElectricCharge"]);
    expect(fly(cold, { temperature: 150 }).used).toBeCloseTo(10, 9);
    expect(fly(cold, { temperature: 250 }).unknown).toEqual([]);
  });

  it("reads the orbit, the speeds and the air as the flight gives them", () => {
    const polar = gated([
      {
        inclinationMin: 80,
        eccentricityMax: 0.1,
        airSpeedMin: 2000,
        staticPressureMax: 0,
      },
    ]);
    const orbit = {
      inclination: 85,
      eccentricity: 0.01,
      argumentOfPeriapsis: 10,
    };
    expect(
      fly(polar, { orbit, airSpeed: 2200, staticPressure: 0 }).used,
    ).toBeCloseTo(10, 9);
    expect(
      fly(polar, {
        orbit: { ...orbit, inclination: 20 },
        airSpeed: 2200,
        staticPressure: 0,
      }).used,
    ).toBeCloseTo(0, 9);
    expect(fly(polar, { airSpeed: 2200, staticPressure: 0 }).unknown).toEqual([
      "ElectricCharge",
    ]);
  });

  it("stops once a part it needs has left the craft", () => {
    expect(fly(gated([{ partsAboard: [PROBE] }])).used).toBeCloseTo(10, 9);
    expect(fly(gated([{ partsAboard: ["gone"] }])).used).toBeCloseTo(0, 9);
  });

  it("is not known when it names a gate its model does not declare", () => {
    const m = gated([{ landed: false }]);
    expect(fly({ ...m, gates: [] }).unknown).toEqual(["ElectricCharge"]);
  });
});

describe("a process not known wherever it runs, under a gate", () => {
  const drill: PredictionModel = {
    id: "drill",
    gates: [{ id: "ground", label: "Drill", anyOf: [{ landed: true }] }],
    processes: [
      {
        partId: PROBE,
        inputs: { ElectricCharge: 0.1 },
        outputs: {},
        gate: "ground",
        notKnownWhile: [],
      },
    ],
  };
  const fly = (landedFrom: number) => {
    const run = new ModelRun([drill], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    for (let t = 0; t <= 100; t++)
      run.advance(live, step({ t, landed: t >= landedFrom }), t === 0 ? 0 : 1);
    return run.unknown();
  };

  it("stays known where its gate does not let it run, and is not known from where it does", () => {
    expect(fly(1_000)).toEqual([]);
    expect(fly(40)).toEqual([{ resource: "ElectricCharge", from: 40 }]);
  });
});

describe("a store no part carries", () => {
  const filling = (capacity: number): PredictionModel => ({
    id: "experiment",
    stores: [{ resource: "data.goo", capacity }],
    processes: [
      {
        partId: PROBE,
        inputs: { ElectricCharge: 0.1 },
        outputs: { "data.goo": 1 },
      },
    ],
  });
  const fly = (m: PredictionModel) => {
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    const start = live.amountOf("ElectricCharge");
    for (let t = 0; t <= 100; t++)
      run.advance(live, step({ t }), t === 0 ? 0 : 1);
    return {
      stored: live.amountOf("data.goo"),
      used: start - live.amountOf("ElectricCharge"),
      copy: new LiveCraft(live).amountOf("data.goo"),
    };
  };

  it("fills like a tank and stops what fills it once full", () => {
    const { stored, used, copy } = fly(filling(30));
    expect(stored).toBeCloseTo(30, 6);
    expect(used).toBeCloseTo(3, 6);
    expect(copy).toBeCloseTo(30, 6);
  });

  it("stops nothing while it has room", () => {
    expect(fly(filling(1_000)).used).toBeCloseTo(10, 6);
  });
});

describe("a process scaled by what the craft holds", () => {
  const lab = (amount: number, scaledBy?: string): PredictionModel => ({
    id: "lab",
    stores: [
      { resource: "lab.data", capacity: 1_000, amount },
      { resource: "lab.science", capacity: 500, amount: 0 },
    ],
    processes: [
      {
        partId: PROBE,
        inputs: { "lab.data": 0.001 },
        outputs: { "lab.science": 0.005 },
        ...(scaledBy ? { scaledBy } : {}),
      },
    ],
  });
  const fly = (m: PredictionModel, seconds: number) => {
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    for (let t = 0; t <= seconds; t++)
      run.advance(live, step({ t }), t === 0 ? 0 : 1);
    return {
      data: live.amountOf("lab.data"),
      science: live.amountOf("lab.science"),
    };
  };

  it("drains the store in proportion to what is left, so it decays and does not run out", () => {
    const { data, science } = fly(lab(100, "lab.data"), 1_000);
    /* A share of 0.001 a second of 100 held, for 1000 seconds, leaves e^-1 of it. */
    expect(data).toBeCloseTo(100 * Math.exp(-1), 0);
    /* Each unit of data makes five of science, so what was drained is made five times over. */
    expect(science).toBeCloseTo(5 * (100 - data), 6);
  });

  it("runs at the rate given whatever is held when it is scaled by nothing", () => {
    const { data } = fly(lab(100), 1_000);
    /* A thousandth of a unit a second for a thousand seconds, whatever the store holds. */
    expect(data).toBeCloseTo(99, 6);
  });

  it("makes nothing from an empty store", () => {
    expect(fly(lab(0, "lab.data"), 100)).toEqual({ data: 0, science: 0 });
  });
});

describe("a store's own name", () => {
  it("names a store that is not known by its label, as the operator reads it", () => {
    const m: PredictionModel = {
      id: "experiment",
      stores: [{ resource: "data.goo", capacity: 10, label: "Goo data" }],
      processes: [
        {
          partId: PROBE,
          inputs: { ElectricCharge: 0.1 },
          outputs: { "data.goo": 1 },
          notKnownWhile: [],
        },
      ],
    };
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    run.advance(live, step({ t: 0 }), 0);
    run.advance(live, step({ t: 1 }), 1);
    expect(run.unknown()).toContainEqual({
      resource: "data.goo",
      name: "Goo data",
      from: 0,
    });
    expect(run.events.map((e) => e.text)).toContain("Goo data not known");
  });
});

describe("a process that names the biome in its store", () => {
  const perBiome: PredictionModel = {
    id: "experiment",
    stores: [
      { resource: "data.goo.Shores", capacity: 1_000 },
      { resource: "data.goo.Grasslands", capacity: 1_000 },
    ],
    processes: [
      {
        partId: PROBE,
        inputs: { ElectricCharge: 0.1 },
        outputs: { "data.goo.{biome}": 1 },
      },
    ],
  };
  const fly = (biomeAt: (t: number) => string | undefined) => {
    const run = new ModelRun([perBiome], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    for (let t = 0; t <= 100; t++)
      run.advance(live, step({ t, biome: biomeAt(t) }), t === 0 ? 0 : 1);
    return {
      shores: live.amountOf("data.goo.Shores"),
      grass: live.amountOf("data.goo.Grasslands"),
      unknown: run.unknown().map((u) => u.resource),
    };
  };

  it("fills the store of the biome the craft is over and no other", () => {
    const r = fly((t) => (t < 60 ? "Shores" : "Grasslands"));
    expect(r.shores).toBeCloseTo(59, 6);
    expect(r.grass).toBeCloseTo(41, 6);
    expect(r.unknown).toEqual([]);
  });

  it("leaves every store it could fill not known from the first step the biome is not known", () => {
    const r = fly((t) => (t < 40 ? "Shores" : undefined));
    expect(r.unknown.sort()).toEqual([
      "ElectricCharge",
      "data.goo.Grasslands",
      "data.goo.Shores",
    ]);
  });
});

describe("a gate on the craft's latitude", () => {
  const north: PredictionModel = {
    id: "hemisphere",
    gates: [
      {
        id: "north",
        label: "North",
        anyOf: [{ latitudeAbove: 0 }],
      },
      {
        id: "landed-north",
        label: "Landed north",
        anyOf: [{ latitudeNotMultipleOf: 90 }],
      },
    ],
    stores: [
      { resource: "n", capacity: 1_000 },
      { resource: "ln", capacity: 1_000 },
    ],
    processes: [
      { partId: PROBE, inputs: {}, outputs: { n: 1 }, gate: "north" },
      { partId: PROBE, inputs: {}, outputs: { ln: 1 }, gate: "landed-north" },
    ],
  };
  const at = (latitude: number | undefined) => {
    const run = new ModelRun([north], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    for (let t = 0; t <= 10; t++)
      run.advance(live, step({ t, latitude }), t === 0 ? 0 : 1);
    return {
      n: live.amountOf("n"),
      ln: live.amountOf("ln"),
      unknown: run.unknown().map((u) => u.resource),
    };
  };

  it("takes the hemisphere by a mod's two rules, which differ only at 0 and the poles", () => {
    expect(at(30)).toMatchObject({ n: 10, ln: 10 });
    expect(at(-30)).toMatchObject({ n: 0, ln: 10 });
    expect(at(0)).toMatchObject({ n: 0, ln: 0 });
    expect(at(90)).toMatchObject({ n: 10, ln: 0 });
    expect(at(-90)).toMatchObject({ n: 0, ln: 0 });
  });

  it("is not known where the craft has no latitude", () => {
    expect(at(undefined).unknown.sort()).toEqual(["ln", "n"]);
  });
});

describe("whether the rates the models run at follow the place", () => {
  const gatedOnAltitude = (min: number): PredictionModel => ({
    id: "band",
    gates: [{ id: "band", label: "Band", anyOf: [{ altitudeMin: min }] }],
    resources: [
      {
        partId: PROBE,
        resource: "ElectricCharge",
        perSecond: -1,
        gate: "band",
      },
    ],
  });
  const started = (m: PredictionModel) => {
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    run.advance(live, step(), 0);
    return { run, live };
  };
  const low = step({ altitude: 100_000 });
  const high = step({ altitude: 300_000 });

  it("differ where a gate on altitude holds at one step and not at another", () => {
    const { run, live } = started(gatedOnAltitude(200_000));
    expect(run.differsAcross(live, [low, high])).toBe(true);
  });

  it("do not where the gate holds at every step, or where nothing is gated", () => {
    const gated = started(gatedOnAltitude(50_000));
    expect(gated.run.differsAcross(gated.live, [low, high])).toBe(false);
    const free = started({
      id: "free",
      resources: [{ partId: PROBE, resource: "ElectricCharge", perSecond: -1 }],
    });
    expect(free.run.differsAcross(free.live, [low, high])).toBe(false);
  });

  it("follow the light for a rate that is sunlit, and not for one that is not", () => {
    const sunny = started({
      id: "sunny",
      resources: [
        {
          partId: PROBE,
          resource: "ElectricCharge",
          perSecond: 1,
          when: { kind: "sunlit" },
        },
      ],
    });
    expect(sunny.run.followsLight).toBe(true);
    expect(started(gatedOnAltitude(1)).run.followsLight).toBe(false);
  });
});

describe("a recipe that sends data home at the link's rate", () => {
  const SENDING_DRAW = 2;
  const sender = (waiting: number, makes = 0): PredictionModel => ({
    id: "sender",
    stores: [
      { resource: PREDICTION_DATA_TO_SEND, capacity: 1_000, amount: waiting },
    ],
    processes: [
      ...(makes > 0
        ? [
            {
              partId: PROBE,
              inputs: {},
              outputs: { [PREDICTION_DATA_TO_SEND]: makes },
            },
          ]
        : []),
      {
        partId: PROBE,
        inputs: { ElectricCharge: SENDING_DRAW, [PREDICTION_DATA_TO_SEND]: 1 },
        outputs: { "data.sent": 1 },
        dumps: ["data.sent"],
        inContact: true,
        perLinkRate: [PREDICTION_DATA_TO_SEND],
      },
    ],
  });
  const fly = (
    m: PredictionModel,
    seconds: number,
    linkRate: (t: number) => number | null | undefined,
  ) => {
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    const before = live.amountOf("ElectricCharge");
    for (let t = 0; t <= seconds; t++) {
      const rate = linkRate(t);
      run.advance(
        live,
        step({ t, ...(rate === undefined ? {} : { linkRate: rate }) }),
        t === 0 ? 0 : 1,
      );
    }
    return {
      waiting: live.amountOf(PREDICTION_DATA_TO_SEND),
      charge: before - live.amountOf("ElectricCharge"),
      unknown: run.unknown().map((u) => u.resource),
    };
  };

  it("drains what waits at the link's rate and draws the whole sending draw while it does", () => {
    const { waiting, charge } = fly(sender(10), 10, () => 0.5);
    expect(waiting).toBeCloseTo(5, 6);
    expect(charge).toBeCloseTo(10 * SENDING_DRAW, 6);
  });

  it("stops drawing once nothing waits", () => {
    const { waiting, charge } = fly(sender(10), 60, () => 0.5);
    expect(waiting).toBeCloseTo(0, 6);
    /* 10 MB at 0.5 MB/s is 20 s of sending. */
    expect(charge).toBeCloseTo(20 * SENDING_DRAW, 6);
  });

  it("draws the share of the sending draw that the data made takes of the link", () => {
    const { waiting, charge } = fly(sender(0, 0.1), 100, () => 100);
    expect(waiting).toBeCloseTo(0, 6);
    /* 0.1 MB/s over a link of 100 MB/s is a thousandth of the link. */
    expect(charge).toBeCloseTo(100 * SENDING_DRAW * 0.001, 6);
  });

  it("sends and draws nothing while there is no contact, and what is made waits", () => {
    const { waiting, charge } = fly(sender(0, 0.1), 100, () => 0);
    expect(waiting).toBeCloseTo(10, 6);
    expect(charge).toBeCloseTo(0, 6);
  });

  it("sends what waited once contact returns", () => {
    const { waiting, charge } = fly(sender(0, 0.1), 200, (t) =>
      t <= 100 ? 0 : 100,
    );
    expect(waiting).toBeCloseTo(0, 6);
    /* 20 MB in all crossed a link of 100 MB/s: 0.2 s of the whole draw. */
    expect(charge).toBeCloseTo(0.2 * SENDING_DRAW, 6);
  });

  it.each([
    ["the comms model cannot say", null],
    ["the flight was given no link rate", undefined],
  ])("leaves the charge and the data not known where %s", (_, rate) => {
    const { unknown } = fly(sender(10), 10, () => rate);
    expect(unknown).toContain("ElectricCharge");
    expect(unknown).toContain(PREDICTION_DATA_TO_SEND);
  });

  const withRule = (rule: "stopped" | "full"): PredictionModel => {
    const m = sender(10);
    return {
      ...m,
      processes: (m.processes ?? []).map((p) => ({
        ...p,
        whileRateNotKnown: rule,
      })),
    };
  };

  it.each([
    [null],
    [undefined],
  ])("sends and draws nothing where the rate is not known (%s) and the recipe says it is stopped then", (rate) => {
    const { waiting, charge, unknown } = fly(
      withRule("stopped"),
      10,
      () => rate,
    );
    expect(waiting).toBeCloseTo(10, 6);
    expect(charge).toBeCloseTo(0, 6);
    expect(unknown).toEqual([]);
  });

  it.each([
    [null],
    [undefined],
  ])("draws the whole sending draw and leaves the data where the rate is not known (%s) and the recipe says it runs in full then", (rate) => {
    const { waiting, charge, unknown } = fly(withRule("full"), 10, () => rate);
    expect(waiting).toBeCloseTo(10, 6);
    expect(charge).toBeCloseTo(10 * SENDING_DRAW, 6);
    expect(unknown).toEqual([]);
  });

  it("follows the rate where it is known, whatever the recipe says of a rate not known", () => {
    const { waiting, charge } = fly(withRule("full"), 60, () => 0.5);
    expect(waiting).toBeCloseTo(0, 6);
    expect(charge).toBeCloseTo(20 * SENDING_DRAW, 6);
  });
});

describe("a flight given the link's rate along it", () => {
  const draws = (perSecond: number): PredictionModel => ({
    id: "sender",
    resources: [{ partId: PROBE, resource: "ElectricCharge", perSecond }],
  });
  const whileInContact: PredictionModel = {
    id: "sender",
    processes: [
      {
        partId: PROBE,
        inputs: { ElectricCharge: 0.01 },
        outputs: { "data.sent": 1 },
        dumps: ["data.sent"],
        inContact: true,
      },
    ],
  };
  const model: PredictionModel = { ...draws(-0.02), linked: whileInContact };
  /* The charge at `t`, its series read as straight lines between its entries, as Supplies reads it. */
  const chargeOf = (run: PredictionRun, t: number) => {
    const series = run.resources ?? [];
    const after = series.findIndex((r) => r.t >= t);
    if (after < 0) return undefined;
    const b = series[after].amounts.ElectricCharge;
    if (after === 0 || series[after].t === t) return b;
    const a = series[after - 1].amounts.ElectricCharge;
    const share =
      (t - series[after - 1].t) / (series[after].t - series[after - 1].t);
    const between = (x: number | undefined, y: number | undefined) =>
      x === undefined || y === undefined ? undefined : x + (y - x) * share;
    return {
      ...b,
      current: between(a.current, b.current) ?? b.current,
      low: between(a.low, b.low),
      high: between(a.high, b.high),
    };
  };
  const chargeAt = (run: PredictionRun, t: number) => chargeOf(run, t)?.current;

  it("flies the model itself while it is given no link rate", async () => {
    const run = await fly(input(model));
    expect(chargeAt(run, 100)).toBeCloseTo(CHARGE - 2, 1);
    expect(run.unknown).toBeUndefined();
  });

  it("flies the linked model in its place, at the rate of each stretch", async () => {
    const run = await fly({
      ...input(model),
      linkRate: [
        { t: 0, megabytesPerSecond: 1 },
        { t: 50, megabytesPerSecond: 0 },
        { t: 100_000, megabytesPerSecond: 0 },
      ],
    });
    /* In contact for the first 50 s at 0.01 a second, then not at all. */
    expect(chargeAt(run, 100)).toBeCloseTo(CHARGE - 0.5, 1);
    expect(chargeAt(run, 200)).toBeCloseTo(CHARGE - 0.5, 1);
  });

  it("carries the charge on as a range past the last moment the rate is given for, where the linked model gives its two ends", async () => {
    const ended = (rule: "stopped" | "full"): PredictionModel => ({
      id: "sender",
      processes: (whileInContact.processes ?? []).map((p) => ({
        ...p,
        whileRateNotKnown: rule,
      })),
    });
    const run = await fly({
      ...input({
        ...draws(-0.02),
        linked: {
          ...ended("stopped"),
          bounds: { least: ended("stopped"), most: ended("full") },
        },
      }),
      linkRate: [
        { t: 0, megabytesPerSecond: 0 },
        { t: 60, megabytesPerSecond: 0 },
      ],
    });
    expect(run.unknown).toBeUndefined();
    const at = (t: number) => chargeOf(run, t);
    /* No contact while the rate is given, so nothing is drawn at either end. */
    expect(at(50)?.low ?? at(50)?.current).toBeCloseTo(CHARGE, 1);
    /* Past it the least end draws nothing and the most end 0.01 a second. */
    expect(at(160)?.high).toBeCloseTo(CHARGE, 1);
    expect(at(160)?.low).toBeCloseTo(CHARGE - 1, 1);
  });

  it("lists what the linked model leaves out, in place of what the model itself does", async () => {
    const noted: PredictionModel = {
      ...model,
      gaps: [{ id: "as-range", label: "Sending is a range" }],
      linked: {
        ...whileInContact,
        gaps: [{ id: "relays", label: "Relays are not counted" }],
      },
    };
    const ids = async (i: PredictionInput) =>
      (await predict(i, { paths: keplerPaths, runs: [0] }))?.modelGaps?.map(
        (g) => g.id,
      );
    expect(await ids(input(noted))).toEqual(["as-range"]);
    expect(
      await ids({
        ...input(noted),
        linkRate: [
          { t: 0, megabytesPerSecond: 1 },
          { t: 100_000, megabytesPerSecond: 1 },
        ],
      }),
    ).toEqual(["relays"]);
  });

  it("leaves what follows the link not known past the last moment the rate is given for", async () => {
    const run = await fly({
      ...input(model),
      linkRate: [
        { t: 0, megabytesPerSecond: 1 },
        { t: 60, megabytesPerSecond: 1 },
      ],
    });
    const lost = run.unknown?.find((u) => u.resource === "ElectricCharge");
    expect(lost?.from).toBeGreaterThanOrEqual(60);
    expect(lost?.from).toBeLessThan(62);
  });
});

describe("a flight source", () => {
  const counted: PredictionModel = {
    id: "counter",
    stores: [{ resource: "probe.count", capacity: 1_000_000 }],
    resources: [
      { partId: PROBE, resource: "ElectricCharge", perSecond: -0.001 },
    ],
    switches: [
      { id: "counter.on", partId: PROBE, label: "Counter", initially: true },
    ],
  };

  it("makes what a step was given into the models' stores, at the units a second it gives", () => {
    const run = new ModelRun([counted], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    for (let t = 0; t <= 10; t++)
      run.advance(
        live,
        step({ t, sourced: { "probe.count": 2 } }),
        t === 0 ? 0 : 1,
      );
    expect(live.amountOf("probe.count")).toBeCloseTo(20, 6);
    expect(run.unknown()).toEqual([]);
  });

  it("leaves a resource not known from the step it is given as not known", () => {
    const run = new ModelRun([counted], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    run.advance(live, step({ t: 0 }), 0);
    run.advance(live, step({ t: 1, sourced: { "probe.count": 2 } }), 1);
    run.advance(live, step({ t: 2, sourced: { "probe.count": null } }), 1);
    expect(run.unknown()).toContainEqual({ resource: "probe.count", from: 2 });
  });

  it("says whether a device is on, and not known for one no model declares", () => {
    const run = new ModelRun([counted], munCraft().craft.parts, undefined);
    expect(run.deviceOn("counter.on")).toBe(true);
    expect(run.deviceOn("nothing")).toBeUndefined();
  });

  it("is asked at every step of a flight, after being prepared for the body, and past the plan with no place", async () => {
    const prepared: string[] = [];
    const seen: {
      t: number;
      seconds: number;
      placed: boolean;
      on: boolean | undefined;
    }[] = [];
    const i = input(counted);
    const flown = await simulate(i, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(i.body, i.system),
      flightSources: [
        {
          settings: { perSecond: 2 },
          provider: {
            begin: (settings) => {
              const perSecond =
                typeof settings === "object" &&
                settings !== null &&
                "perSecond" in settings
                  ? Number(settings.perSecond)
                  : Number.NaN;
              return {
                prepare: async (body) => {
                  await Promise.resolve();
                  prepared.push(body);
                },
                step: (state, seconds) => {
                  seen.push({
                    t: state.t,
                    seconds,
                    placed: state.place !== undefined,
                    on: state.on("counter.on"),
                  });
                  return {
                    "probe.count": state.place ? perSecond : null,
                  };
                },
              };
            },
          },
        },
      ],
    });
    expect(prepared[0]).toBe("Kerbin");
    expect(seen.length).toBeGreaterThan(10);
    expect(seen[0].on).toBe(true);
    const placed = seen.filter((s) => s.placed);
    const covered = placed.reduce((sum, s) => sum + s.seconds, 0);
    const lost = flown.unknown?.find((u) => u.resource === "probe.count");
    const at = [...(flown.resources ?? [])]
      .reverse()
      .find((r) => lost === undefined || r.t < lost.from);
    expect(at?.amounts["probe.count"].current).toBeCloseTo(2 * (at?.t ?? 0), 0);
    console.info(
      `longest step ${Math.max(...placed.map((p) => p.seconds))} s over ${placed.length} placed steps`,
    );
    expect(covered).toBeGreaterThan(100);
    /* Past the plan the craft is not placed, and the source says it does not know. */
    expect(seen.some((s) => !s.placed)).toBe(true);
    expect(lost).toBeDefined();
  });

  it("is begun afresh for each flight of a model's two ends", async () => {
    let begun = 0;
    const i = input({
      ...counted,
      bounds: { least: counted, most: counted },
    });
    await simulate(i, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(i.body, i.system),
      flightSources: [
        {
          provider: {
            begin: () => {
              begun += 1;
              return { step: () => ({}) };
            },
          },
        },
      ],
    });
    expect(begun).toBe(3);
  });
});

describe("a recipe that says what it does while the rate is not known", () => {
  it("does not lose the charge when the data it would send is not known, since it draws none of it then", () => {
    const m: PredictionModel = {
      id: "sender",
      stores: [{ resource: PREDICTION_DATA_TO_SEND, capacity: 1_000 }],
      processes: [
        {
          partId: PROBE,
          inputs: { ElectricCharge: 2, [PREDICTION_DATA_TO_SEND]: 1 },
          outputs: { ElectricCharge: 0 },
          inContact: true,
          perLinkRate: [PREDICTION_DATA_TO_SEND],
          whileRateNotKnown: "full",
        },
      ],
    };
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    const before = live.amountOf("ElectricCharge");
    run.advance(live, step({ t: 0 }), 0);
    for (let t = 1; t <= 10; t++)
      run.advance(
        live,
        step({ t, sourced: { [PREDICTION_DATA_TO_SEND]: null } }),
        1,
      );
    expect(run.unknown().map((u) => u.resource)).toEqual([
      PREDICTION_DATA_TO_SEND,
    ]);
    expect(before - live.amountOf("ElectricCharge")).toBeCloseTo(20, 6);
  });
});

describe("a device that stops itself when the craft has no room left", () => {
  /** A scanner that fills a drive of 10 in 10 s and draws half a unit of charge a second, beside a sender that empties the drive at 2 a second while it is on. */
  const model = (initially = true): PredictionModel => ({
    id: "scanner",
    stores: [{ resource: "drive", capacity: 10 }],
    switches: [
      {
        id: "scanner",
        partId: PROBE,
        label: "Scanner",
        initially,
        actions: [
          { label: "Stop", sets: "off" },
          { label: "Start", sets: "on" },
        ],
        stopsWhenFull: { resource: "drive" },
      },
      { id: "sender", partId: PROBE, label: "Sender", initially: false },
    ],
    resources: [
      { partId: PROBE, resource: "drive", perSecond: 1, switch: "scanner" },
      {
        partId: PROBE,
        resource: "ElectricCharge",
        perSecond: -0.5,
        switch: "scanner",
      },
      { partId: PROBE, resource: "drive", perSecond: -2, switch: "sender" },
    ],
  });
  const fly = (
    m: PredictionModel,
    until: number,
    at?: (run: ModelRun, t: number) => void,
  ) => {
    const run = new ModelRun([m], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    const before = live.amountOf("ElectricCharge");
    const states: (boolean | undefined)[] = [];
    for (let t = 0; t <= until; t++) {
      at?.(run, t);
      run.advance(live, step({ t }), t === 0 ? 0 : 1);
      states.push(run.devices.state("scanner"));
    }
    return {
      run,
      states,
      drive: live.amountOf("drive"),
      charge: before - live.amountOf("ElectricCharge"),
    };
  };

  it("stops once the store is full, and draws and makes nothing while it is stopped", () => {
    const { states, drive, charge, run } = fly(model(), 60);
    expect(states[5]).toBe(true);
    expect(states[12]).toBe(false);
    expect(states[60]).toBe(false);
    expect(drive).toBeCloseTo(10, 6);
    /* Ten seconds of scanning at half a unit a second, and no more. */
    expect(charge).toBeGreaterThanOrEqual(5 - 1e-6);
    expect(charge).toBeLessThanOrEqual(5.5 + 1e-6);
    expect(run.unknown()).toEqual([]);
  });

  it("starts again once there is room", () => {
    const { states } = fly(model(), 40, (run, t) => {
      if (t === 20) run.devices.set("sender", true);
    });
    expect(states[19]).toBe(false);
    expect(states[23]).toBe(true);
  });

  it("does not hear a stop while it is stopped for room, and starts again when there is room, as the game's own scanner does", () => {
    const { states } = fly(model(), 40, (run, t) => {
      if (t === 15) run.devices.act(PROBE, "Stop");
      if (t === 20) run.devices.set("sender", true);
    });
    expect(states[16]).toBe(false);
    expect(states[23]).toBe(true);
  });

  it("stays off after a stop that came while it was running", () => {
    const { states, drive } = fly(model(), 40, (run, t) => {
      if (t === 5) run.devices.act(PROBE, "Stop");
    });
    expect(states[6]).toBe(false);
    expect(states[40]).toBe(false);
    expect(drive).toBeLessThan(6);
  });

  describe("with what it made still owed to the store", () => {
    /** A scanner that makes 3 units a second, owed to a drive of 10 that a sender empties at 1 a second. */
    const owing: PredictionModel = {
      id: "scanner",
      stores: [
        { resource: "drive", capacity: 10 },
        { resource: "owed", capacity: 1e6 },
      ],
      switches: [
        {
          id: "scanner",
          partId: PROBE,
          label: "Scanner",
          initially: true,
          actions: [{ label: "Stop", sets: "off" }],
          stopsWhenFull: { resource: "drive", owed: "owed" },
        },
      ],
      resources: [
        { partId: PROBE, resource: "owed", perSecond: 3, switch: "scanner" },
        { partId: PROBE, resource: "drive", perSecond: -1 },
      ],
      processes: [
        {
          partId: PROBE,
          inputs: { owed: 100 },
          outputs: { drive: 100 },
          switch: "scanner",
        },
      ],
    };
    const flown = (
      seconds: number,
      dt: number,
      at?: (run: ModelRun, t: number) => void,
    ) => {
      const run = new ModelRun([owing], munCraft().craft.parts, undefined);
      const live = new LiveCraft(munCraft().craft);
      let off = 0;
      let counted = 0;
      const steps = Math.round(seconds / dt);
      for (let i = 0; i <= steps; i++) {
        const t = i * dt;
        at?.(run, t);
        run.advance(live, step({ t }), i === 0 ? 0 : dt);
        if (t < 100) continue;
        counted += dt;
        if (run.devices.state("scanner") === false) off += dt;
      }
      return { run, live, halted: off / counted };
    };

    it("stays stopped until all it owes is stored, so it is off the same share of the time whatever the step", () => {
      /* Making 3 a second against 1 a second sent leaves it off two seconds in three. */
      expect(flown(1300, 1).halted).toBeCloseTo(2 / 3, 1);
      expect(flown(1300, 0.1).halted).toBeCloseTo(2 / 3, 1);
    });

    it("stores what it owes while it is stopped, so the drive stays full and little is left owed", () => {
      const { live } = flown(400, 1);
      expect(live.amountOf("drive")).toBeCloseTo(10, 6);
      expect(live.amountOf("owed")).toBeLessThan(3 + 1e-6);
    });

    it("does not hear a stop while it is stopped, and scans on once what it owes is stored", () => {
      let stoppedAt: number | undefined;
      let onAgain = false;
      flown(130, 1, (run, t) => {
        if (
          stoppedAt === undefined &&
          t > 100 &&
          run.devices.haltedItself("scanner")
        ) {
          run.devices.act(PROBE, "Stop");
          stoppedAt = t;
        }
        if (stoppedAt !== undefined && run.devices.state("scanner"))
          onAgain = true;
      });
      expect(stoppedAt).toBeDefined();
      expect(onAgain).toBe(true);
    });
  });

  it("is not known while the store's amount is not known", () => {
    const m = model();
    const { states } = fly(
      {
        ...m,
        processes: [
          {
            partId: PROBE,
            inputs: {},
            outputs: { drive: 0.1 },
            notKnownWhile: [],
          },
        ],
      },
      5,
    );
    expect(states[5]).toBeUndefined();
  });
});

describe("a building consequence that names a store", () => {
  const model = (store?: string): PredictionModel => ({
    id: "test.accumulator",
    stores: [
      { resource: "Input", capacity: 10, amount: 0 },
      { resource: "Level", capacity: 8, amount: 2 },
    ],
    conditions: [
      {
        id: "starved",
        resource: "Input",
        atOrBelow: 0,
        effects: [],
        followedBy: {
          afterSeconds: 100,
          recoversPerStep: 0.01,
          startsAt: 0.25,
          mark: "Lost",
          ...(store ? { store } : {}),
        },
      },
    ],
  });
  const flown = (store: string | undefined) => {
    const r = new ModelRun([model(store)], munCraft().craft.parts, undefined);
    const live = new LiveCraft(munCraft().craft);
    const level: number[] = [];
    let t = 0;
    const move = (seconds: number) => {
      for (let i = 0; i < seconds; i++) {
        t += 1;
        r.advance(live, step({ t, gameStepSeconds: 1 }), 1);
      }
      level.push(live.amountOf("Level"));
    };
    r.advance(live, step({ t: 0 }), 0);
    move(40);
    live.adjust("Input", 5);
    move(40);
    return level;
  };

  it("fills the store at the rate its arrival implies while the input is gone, and drains it when the input returns", () => {
    const [starved, restored] = flown("Level");
    /* 0.25 of 8 is 2 units at the start, and 40 s of 100 builds another 0.4 of the capacity. */
    expect(starved).toBeCloseTo(2 + 0.4 * 8, 1);
    expect(restored).toBeLessThan(starved);
  });

  it("leaves the store alone for a consequence that names none", () => {
    expect(flown(undefined)).toEqual([2, 2]);
  });
});
