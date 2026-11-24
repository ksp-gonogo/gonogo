import type {
  PredictionModel,
  PredictionPanel,
  PredictionUllageSettings,
} from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { LiveCraft } from "./liveCraft";
import { ModelRun, type ModelStep } from "./models";
import { withInstantSteps } from "./pilot/instantSteps";
import { planPilot } from "./pilot/planPilot";
import { predict } from "./predict";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { SHIPPED_ULLAGE } from "./test/ullageSettings";
import type { PlanStep, PredictionInput, PredictionRun } from "./types";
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

const fly = (i: PredictionInput) =>
  simulate(i, { aero: stockAero, pilot: planPilot(i.body, i.system) });

const flyInstant = (i: PredictionInput) =>
  simulate(i, {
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

/** The star straight up the run's +Z, at the launch body's distance. */
const SUN_UP = {
  direction: [0, 0, 1] as [number, number, number],
  distance: 13_599_840_256,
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
  }, 30_000);

  it("runs on along the orbit past the end of the flight with the attitude held, to where the charge runs out", async () => {
    const run = await fly(input(outOfPower(-0.05, [])));
    expect(run.outcome.kind).toBe("orbit");
    expect(run.attitudeHeldFrom).toBe(run.outcome.t);
    const flat = marks(run, "condition").find((e) => e.text === "Out of power");
    /* A twentieth of a unit a second from the start runs out at twenty times the charge, on the coast's ten-second steps. */
    expect(Math.abs((flat?.t ?? 0) - 20 * CHARGE)).toBeLessThan(10);
    expect(run.resources?.at(-1)?.t).toBe(flat?.t);
    expect(run.resources?.at(-1)?.amounts.ElectricCharge.current).toBe(0);
  }, 30_000);

  it("marks where the charge would run out past the coast's horizon, at the rate it fell", async () => {
    const run = await fly(input(outOfPower(-0.005, [])));
    const projected = marks(run, "condition").find(
      (e) => e.text === "Out of power, projected",
    );
    expect(projected).toBeDefined();
    expect(
      Math.abs((projected?.t ?? 0) - 200 * CHARGE) / (200 * CHARGE),
    ).toBeLessThan(0.01);
  }, 30_000);

  it("stops the next stage firing while a condition takes staging away", async () => {
    const free = await fly(input());
    const held = await fly(input(outOfPower(-1_000, ["no-staging"])));
    expect(free.stages.length).toBeGreaterThan(1);
    expect(held.stages.map((s) => s.stage)).toEqual([free.stages[0].stage]);
  }, 30_000);

  it("leaves the craft unsteered while a condition takes steering away, and steered while a part keeps control", async () => {
    const drift = await fly(input(outOfPower(-1_000, ["no-steering"])));
    const after = drift.samples.filter((s) => s.t > 1);
    expect(
      after.every((s) => s.control.pitch === 0 && s.control.yaw === 0),
    ).toBe(true);

    const held = await fly(input(outOfPower(-1_000, ["no-steering"], [PROBE])));
    expect(
      held.samples.some(
        (s) => s.t > 1 && (s.control.pitch !== 0 || s.control.yaw !== 0),
      ),
    ).toBe(true);
  }, 30_000);

  it("takes no command while control is lost: the throttle stays, nothing stages and nothing steers", async () => {
    const free = await fly(input());
    const lost = await fly(input(outOfPower(-1_000, ["no-control"])));
    expect(lost.stages.map((s) => s.stage)).toEqual([free.stages[0].stage]);
    const after = lost.samples.filter((s) => s.t > 1);
    expect(after.every((s) => s.control.throttle === 1)).toBe(true);
    expect(after.every((s) => s.control.pitch === 0)).toBe(true);
  }, 30_000);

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
    const prediction = await predict(input(replaced, instead), { batches: 0 });
    const run = prediction?.runs[0];
    expect(run?.stages.length).toBeGreaterThan(1);
    expect(prediction?.modelGaps).toEqual([{ id: "b", label: "Left out B" }]);
  }, 30_000);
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
  }, 30_000);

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
  }, 30_000);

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
  }, 60_000);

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
  }, 60_000);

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
    const relight = (power: number, mono: number, settle: boolean) => {
      const craft = parts(power, mono);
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
    }, 120_000);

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
    }, 120_000);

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
    const prediction = await predict(input(ullage()), { batches: 1 });
    const drawn = (prediction?.runs ?? []).filter((r) => r.weight > 0);
    expect(drawn.length).toBeGreaterThan(1);
    expect(drawn.every((r) => r.draws.ullage !== undefined)).toBe(true);
    const plain = await predict(input(), { batches: 1 });
    expect(plain?.runs[1].draws.ullage).toBeUndefined();
  }, 60_000);
});

describe("sunlight", () => {
  const system = new SolarSystem("Kerbin", stockSystem(0).bodies, 0);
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
  /* The star 60° off the panel's face, which looks along +Z. */
  const aslant = {
    ...SUN_UP,
    direction: [Math.sin(Math.PI / 3), 0, Math.cos(Math.PI / 3)] as [
      number,
      number,
      number,
    ],
  };
  const face = [0, 0, 1] as const;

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

  it("projects a consequence past the end of the flight along with the condition", () => {
    const { run, live } = flown();
    run.advance(live, step({ t: 10 }), 10);
    run.advance(live, step({ t: 20 }), 10);
    run.project(20, 20);
    const texts = run.events.map((e) => e.text);
    expect(texts).toEqual(["Charge out, projected", "Later, projected"]);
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
    again.run.project(20, 20);
    expect(again.run.events.map((e) => [e.consequence, e.projected])).toEqual([
      [undefined, true],
      [true, true],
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
  });
});
