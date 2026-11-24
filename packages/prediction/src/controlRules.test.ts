import type {
  PredictionControlRule,
  PredictionModel,
} from "@ksp-gonogo/sitrep-sdk";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { LiveCraft } from "./liveCraft";
import { ModelRun, type ModelStep } from "./models";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const PROBE = "236635546";
const LOWER_TANK = "219641985";
const DECOUPLER = "3575096243";
const CHARGE = "ElectricCharge";

const words = {
  locked: "No control",
  axialOnly: "Axial only",
  overLimit: "{mass} against {limit}",
  noUnits: "no units left",
  outOfRange: "out of range",
  unpowered: "no charge",
  leavesRange: "Leaves range",
};

const model = (rule: Partial<PredictionControlRule> = {}): PredictionModel => ({
  id: "test.control",
  controlRules: [{ id: "control", units: [], words, ...rule }],
});

const step = (over: Partial<ModelStep> = {}): ModelStep => ({
  t: 0,
  body: "Kerbin",
  altitude: 100_000,
  attitude: [0, 0, 0, 1],
  steering: 0,
  onPad: false,
  landed: false,
  clamped: false,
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

const craft = () => munCraft().craft;
const tonnes = () => new LiveCraft(craft()).massLessClamps();

/** Runs a rule over one step of a fresh craft, and closes the run where that step is. */
const judge = (
  rule: Partial<PredictionControlRule>,
  over?: Partial<ModelStep>,
) => {
  const run = new ModelRun([model(rule)], craft().parts, undefined);
  const live = new LiveCraft(craft());
  run.advance(live, step(over), 0);
  const effects = run.effects();
  run.closeBands(10);
  return { run, live, effects };
};

describe("a control rule", () => {
  it("finds a craft heavier than the most its units control not controlled, with both figures", () => {
    const mass = tonnes();
    const { run, effects } = judge({
      units: [{ partId: PROBE, massLimit: mass - 1 }],
    });
    expect([...effects].sort()).toEqual(["no-sas", "no-steering"]);
    expect(run.controlBands).toHaveLength(1);
    const [band] = run.controlBands;
    expect(band).toMatchObject({
      rule: "control",
      state: "locked",
      cause: "over-limit",
      from: 0,
      to: 10,
    });
    expect(band.mass).toBeCloseTo(mass, 9);
    expect(band.limit).toBeCloseTo(mass - 1, 9);
  });

  it("leaves a craft inside the limit controlled, to the tonne it weighs", () => {
    const { run, effects } = judge({
      units: [{ partId: PROBE, massLimit: tonnes() }],
    });
    expect(effects.size).toBe(0);
    expect(run.controlBands).toEqual([]);
  });

  it("takes the largest limit of one unit, and does not add two units' limits together", () => {
    const mass = tonnes();
    const { run } = judge({
      units: [
        { partId: PROBE, massLimit: mass * 0.6 },
        { partId: LOWER_TANK, massLimit: mass * 0.6 },
      ],
    });
    expect(run.controlBands[0]?.cause).toBe("over-limit");
    expect(run.controlBands[0]?.limit).toBeCloseTo(mass * 0.6, 9);
  });

  it("reads a unit with no limit as control at any mass", () => {
    const { effects } = judge({ units: [{ partId: PROBE }] });
    expect(effects.size).toBe(0);
  });

  it("finds a craft on the pad controlled whatever it weighs, as the launch clamps that hold it carry a command part", () => {
    const { run, effects } = judge(
      { units: [{ partId: PROBE, massLimit: 0.01 }] },
      { onPad: true },
    );
    expect(effects.size).toBe(0);
    expect(run.controlBands).toEqual([]);
  });

  it("leaves the throttle to the pilot until a rule that limits it finds the craft not controlled, then reads a setting as full or cut", () => {
    const over = { units: [{ partId: PROBE, massLimit: 0.01 }] };
    expect(judge(over).run.throttleFullOrCut).toBe(false);
    expect(
      judge({ ...over, fullOrCutThrottle: true }).run.throttleFullOrCut,
    ).toBe(true);
    expect(
      judge({ ...over, fullOrCutThrottle: true }, { onPad: true }).run
        .throttleFullOrCut,
    ).toBe(false);
    expect(
      judge({
        units: [{ partId: PROBE, massLimit: tonnes() + 1 }],
        fullOrCutThrottle: true,
      }).run.throttleFullOrCut,
    ).toBe(false);
  });

  it("keeps control at any mass while a part that gives it unlimited is on the craft", () => {
    const { effects } = judge({
      units: [{ partId: PROBE, massLimit: 0.001 }],
      unlimitedBy: [LOWER_TANK],
    });
    expect(effects.size).toBe(0);
  });

  it("finds a craft with no unit left not controlled, and says there are none", () => {
    const { run } = judge({
      units: [{ partId: "not-on-the-craft", massLimit: 100 }],
    });
    expect(run.controlBands[0]).toMatchObject({
      cause: "no-units",
      limit: 0,
    });
  });

  it("says axial only where a unit on the craft allows it", () => {
    const { run } = judge({
      units: [{ partId: PROBE, massLimit: 0.001, allowsAxial: true }],
    });
    expect(run.controlBands[0]?.state).toBe("axial-only");
  });

  it("counts a unit only while the craft holds what it needs, and says so when it does not", () => {
    const run = new ModelRun(
      [model({ units: [{ partId: PROBE, massLimit: 100 }], needs: CHARGE })],
      craft().parts,
      undefined,
    );
    const live = new LiveCraft(craft());
    run.advance(live, step(), 0);
    expect(run.effects().size).toBe(0);
    live.adjust(CHARGE, -live.amountOf(CHARGE));
    run.advance(live, step({ t: 5 }), 5);
    expect(run.effects().size).toBe(2);
    run.closeBands(9);
    expect(run.controlBands).toEqual([
      expect.objectContaining({ cause: "unpowered", from: 5, to: 9 }),
    ]);
  });

  describe("a unit with a range", () => {
    const range = { body: "Kerbin", altitude: 70_000 };
    const ranged = {
      units: [{ partId: PROBE, massLimit: 100, within: range }],
    };

    it("works inside its range and marks nothing", () => {
      const { run, effects } = judge(ranged, { altitude: 60_000 });
      expect(effects.size).toBe(0);
      expect(run.events).toEqual([]);
    });

    it("controls nothing above its range and out of it about another body, and marks where the craft first leaves", () => {
      const run = new ModelRun([model(ranged)], craft().parts, undefined);
      const live = new LiveCraft(craft());
      run.advance(live, step({ t: 0, altitude: 60_000 }), 0);
      run.advance(live, step({ t: 20, altitude: 80_000 }), 20);
      run.advance(live, step({ t: 30, altitude: 90_000 }), 10);
      run.advance(live, step({ t: 40, body: "Mun", altitude: 10_000 }), 10);
      run.closeBands(50);
      expect(run.events).toEqual([
        {
          t: 20,
          kind: "condition",
          text: "Leaves range",
          condition: "control.range",
        },
      ]);
      expect(run.controlBands).toEqual([
        expect.objectContaining({ cause: "out-of-range", from: 20, to: 50 }),
      ]);
    });

    it("marks nothing for a craft whose ranged unit has left it", () => {
      const run = new ModelRun(
        [model({ units: [{ partId: "gone", massLimit: 100, within: range }] })],
        craft().parts,
        undefined,
      );
      run.advance(new LiveCraft(craft()), step({ altitude: 200_000 }), 0);
      expect(run.events).toEqual([]);
    });

    it("keeps control through another unit that has no range", () => {
      const { effects, run } = judge(
        {
          units: [
            { partId: PROBE, massLimit: 100, within: range },
            { partId: LOWER_TANK, massLimit: 100 },
          ],
        },
        { altitude: 200_000 },
      );
      expect(effects.size).toBe(0);
      expect(run.events.map((e) => e.text)).toEqual(["Leaves range"]);
    });
  });
});

describe("a draw while the craft coasts on rails", () => {
  const draws = (onRails: boolean, when: "on-rails" | "off-rails") => {
    const run = new ModelRun(
      [
        {
          id: "test.rails",
          resources: [
            {
              partId: PROBE,
              resource: CHARGE,
              perSecond: -1,
              when: { kind: when },
            },
          ],
        },
      ],
      craft().parts,
      undefined,
    );
    const live = new LiveCraft(craft());
    const before = live.amountOf(CHARGE);
    run.advance(live, step({ onRails }), 0);
    run.advance(live, step({ t: 10, onRails }), 10);
    return before - live.amountOf(CHARGE);
  };

  it("runs a rate marked on rails only while the craft coasts", () => {
    expect(draws(true, "on-rails")).toBeCloseTo(10, 9);
    expect(draws(false, "on-rails")).toBe(0);
  });

  it("runs a rate marked off rails at every other step", () => {
    expect(draws(false, "off-rails")).toBeCloseTo(10, 9);
    expect(draws(true, "off-rails")).toBe(0);
  });
});

describe("a flight under a control rule", () => {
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
  const fly = (rule: Partial<PredictionControlRule>) => {
    const i: PredictionInput = {
      ...munCraft(),
      system: stockSystem(77_560),
      plan: { steps: toOrbit },
      models: [model(rule)],
    };
    return simulate(i, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(i.body, i.system),
    });
  };

  it("lets a craft over its limit leave the pad under the clamps' control and shows it not controlled only from liftoff", async () => {
    const run = await fly({
      fullOrCutThrottle: true,
      units: [{ partId: PROBE, massLimit: 0.01 }],
    });
    expect(run.error).toBeUndefined();
    expect(run.outcome.t).toBeGreaterThan(60);
    expect(run.controlBands?.[0]).toMatchObject({ cause: "over-limit" });
    expect(run.controlBands?.[0].from).toBeGreaterThan(0);
  }, 60_000);

  it("leaves the pilot's throttle alone for a rule that does not hold it", async () => {
    const run = await fly({ units: [{ partId: PROBE, massLimit: 0.01 }] });
    expect(run.error).toBeUndefined();
    expect(run.outcome.t).toBeGreaterThan(60);
  }, 60_000);

  it("shows no control from the moment the stage that holds the only unit is dropped", async () => {
    const run = await fly({
      fullOrCutThrottle: true,
      units: [{ partId: LOWER_TANK, massLimit: tonnes() + 1 }],
    });
    const dropped = run.stages.find((s) => s.t > 0)?.t ?? Number.NaN;
    expect(run.stages.length).toBeGreaterThan(1);
    const [band] = run.controlBands ?? [];
    expect(band).toMatchObject({ cause: "no-units" });
    expect(band.from).toBeCloseTo(dropped, 0);
    expect(run.error).toBeUndefined();
    expect(run.outcome.t).toBeGreaterThan(dropped);
    expect(DECOUPLER).toBeDefined();
  }, 60_000);

  it("marks where the flight first leaves the range of a unit on the craft and shows the craft not controlled from there until it is back inside", async () => {
    const run = await fly({
      units: [
        {
          partId: PROBE,
          massLimit: tonnes() + 1,
          within: { body: "Kerbin", altitude: 60_000 },
        },
      ],
    });
    const left = run.events.find((e) => e.text === "Leaves range");
    expect(left?.t).toBeGreaterThan(0);
    /* The unit works again wherever the flight comes back inside its range, so each stretch outside it is its own band. */
    const [first] = run.controlBands ?? [];
    expect(first).toMatchObject({ cause: "out-of-range" });
    expect(first.from).toBeCloseTo(left?.t ?? Number.NaN, 0);
  }, 60_000);

  it("does not count as met the step being flown when control is lost, and leaves the steps before it", async () => {
    const run = await fly({
      units: [
        {
          partId: PROBE,
          massLimit: tonnes() + 1,
          within: { body: "Kerbin", altitude: 60_000 },
        },
      ],
    });
    const left = run.events.find((e) => e.text === "Leaves range")?.t ?? 0;
    expect(run.steps.map((s) => [s.stepId, s.reachedAt !== undefined])).toEqual(
      [
        ["up", true],
        ["orbit", false],
      ],
    );
    expect(run.steps[0].reachedAt).toBeLessThan(left);
  }, 60_000);

  it("counts a launch met for a craft that cannot be steered, as it asks for a height, and leaves the step after it unmet", async () => {
    const run = await fly({
      fullOrCutThrottle: true,
      units: [{ partId: PROBE, massLimit: 0.01 }],
    });
    expect(run.steps.map((s) => [s.stepId, s.reachedAt !== undefined])).toEqual(
      [
        ["up", true],
        ["orbit", false],
      ],
    );
  }, 60_000);

  it("shows no band for a craft its unit controls from the pad to the orbit", async () => {
    const run = await fly({
      units: [{ partId: PROBE, massLimit: tonnes() + 1 }],
    });
    expect(run.controlBands).toBeUndefined();
  }, 60_000);
});
