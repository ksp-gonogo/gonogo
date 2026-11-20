import type { PredictionModel, PredictionPanel } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { LiveCraft } from "./liveCraft";
import { ModelRun, type ModelStep } from "./models";
import { planPilot } from "./pilot/planPilot";
import { predict } from "./predict";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import type { PlanStep, PredictionInput, PredictionRun } from "./types";

const PROBE = "236635546";
const TERRIER = "2886162814";
const TERRIER_TITLE = 'LV-909 "Terrier" Liquid Fuel Engine';
/** The electric charge the craft carries: the probe core's, the processor part's and two batteries'. */
const CHARGE = 9.999088372113436 + 4.999544186056718 + 2 * 99.99088372113418;

const toOrbit: PlanStep[] = [
  { id: "up", kind: "launch", inputs: { heading: 90, clearAltitude: 10_000 } },
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: 80_000 },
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
  felt: 0,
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
  it("does not light an engine that lights on the ground only, once the craft has left it", async () => {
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

  const unsettled = (chance: number): PredictionModel => ({
    id: "test.ullage",
    engines: [
      {
        partId: TERRIER,
        ullage: {
          settledAbove: 0.5,
          unsettleSeconds: 5,
          failChance: [
            { x: 0, y: chance },
            { x: 1, y: 0 },
          ],
        },
      },
    ],
  });

  it("fails a relight in free fall on the main run when failing is the likelier outcome, and lights it when it is not", async () => {
    const likely = await fly(input(unsettled(0.9)));
    expect(marks(likely, "ignition").map((e) => e.text)).toEqual([
      `Ignition failed: ${TERRIER_TITLE}`,
    ]);
    const unlikely = await fly(input(unsettled(0.4)));
    expect(marks(unlikely, "ignition")).toEqual([]);
    expect(
      unlikely.steps.find((s) => s.stepId === "orbit")?.reachedAt,
    ).toBeDefined();
  }, 30_000);

  it("rolls each drawn run's relights from its own draw, so some of them light and some do not", async () => {
    const prediction = await predict(input(unsettled(0.4)), { batches: 1 });
    const drawn = (prediction?.runs ?? []).filter((r) => r.weight > 0);
    const failed = drawn.filter((r) => marks(r, "ignition").length > 0);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.length).toBeLessThan(drawn.length);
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
