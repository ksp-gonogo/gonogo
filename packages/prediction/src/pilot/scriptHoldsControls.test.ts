import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stockAero } from "../aero/stock";
import type { Pilot, PilotCommand, PilotRun, PilotState } from "../providers";
import { simulate } from "../simulate";
import { munCraft } from "../test/fixtures";
import { stockSystem } from "../test/system";
import { keplerPaths } from "../testing/keplerPaths";
import type { PlanStep } from "../types";
import { withActionGroupSteps } from "./actionGroupSteps";
import { type AlongsideState, handOver } from "./handOver";
import { planPilot, type WaitEndRule } from "./planPilot";
import { withStageSteps } from "./stageSteps";

/** Seconds into the flight a boot script has run its first lines. */
const BEGINS_AT = 0.04;

/** What a boot script does from the pad. */
interface Script {
  /** Which controls it locks, from its first lines. */
  throttle?: boolean;
  steering?: boolean;
  /** Seconds at which it stages, or never. */
  stagesAt?: number;
  /** Seconds until which it is going to stage: running, or in a timed wait, with a stage in its code. */
  willStageUntil?: number;
  /** Metres at which it lets go of everything, or never. */
  letsGoAt?: number;
  /** Seconds at which it stops on an error while holding a control, so nobody is to fly from then. */
  errorsAt?: number;
  /** Seconds at which it ends, with nothing left running. */
  endsAt?: number;
  /** A step of its own later in the plan, which it never reaches. */
  later?: boolean;
  /** Seconds from which it says the plan stalls on it. */
  stallsAt?: number;
}

/** A boot script flying beside the plan, its step reached once it has started. */
function bootScript(script: Script, staged: number[]): Pilot {
  return {
    id: "script",
    alongside: true,
    begin: () => {
      const reached = new Map<string, number>();
      let done = false;
      let ended = false;
      let now = 0;
      return {
        covers: new Set(script.later ? ["boot", "later"] : ["boot"]),
        reached,
        events: [],
        error: undefined,
        get stalled() {
          return script.stallsAt !== undefined && now >= script.stallsAt;
        },
        get finished() {
          return ended;
        },
        step: (s: PilotState): PilotCommand => {
          now = s.t;
          if (s.t < BEGINS_AT)
            return { throttle: 0, leaves: ["throttle", "attitude"] };
          reached.set("boot", reached.get("boot") ?? s.t);
          ended ||= script.endsAt !== undefined && s.t >= script.endsAt;
          if (script.errorsAt !== undefined && s.t >= script.errorsAt)
            return { throttle: 0, leaves: [], abandoned: true };
          done ||=
            script.letsGoAt !== undefined && s.altitude >= script.letsGoAt;
          if (done) return { throttle: 0, leaves: ["throttle", "attitude"] };
          const stage =
            staged.length === 0 &&
            script.stagesAt !== undefined &&
            s.t >= script.stagesAt;
          if (stage) staged.push(s.t);
          return {
            throttle: script.throttle ? 1 : 0,
            ...(script.steering
              ? {
                  attitude: {
                    kind: "heading",
                    heading: 90,
                    pitch: 90,
                  } as const,
                }
              : {}),
            leaves: [
              ...(script.throttle ? [] : (["throttle"] as const)),
              ...(script.steering ? [] : (["attitude"] as const)),
            ],
            ...(stage ? { stage: 1 } : {}),
            ...(s.t < (script.willStageUntil ?? 0) ? { willStage: true } : {}),
          };
        },
      } satisfies PilotRun;
    },
  };
}

const wait = (id: string, seconds: number): PlanStep => ({
  id,
  kind: "wait",
  inputs: { until: "time elapsed", duration: value("s", seconds) },
});

const boot: PlanStep = { id: "boot", kind: "script", inputs: {} };

const up: PlanStep = {
  id: "up",
  kind: "launch",
  inputs: { heading: value("°", 90), clearAltitude: value("m", 200) },
};

const launchOnly: PlanStep[] = [
  boot,
  up,
  wait("first", 5),
  {
    id: "ag1",
    kind: "action-group",
    inputs: { group: 1, label: "", armed: "yes", when: "none" },
  },
  wait("last", 5),
];

const toOrbit: PlanStep[] = [
  boot,
  up,
  {
    id: "orbit",
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("km", 80) },
  },
];

/* The craft with every engine a solid motor's: lit, it burns whatever the throttle is. */
const solidOnly = () => {
  const base = munCraft();
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.map((p) =>
        p.engine ? { ...p, engine: { ...p.engine, throttleLocked: true } } : p,
      ),
    },
  };
};

async function fly(
  script: Script,
  steps: PlanStep[],
  maxTime: number,
  rules: WaitEndRule[] = [],
  base = munCraft(),
) {
  const staged: number[] = [];
  const system = stockSystem(0);
  const run = await simulate(
    { ...base, system, plan: { steps } },
    {
      paths: keplerPaths,
      aero: stockAero,
      pilot: handOver(
        bootScript(script, staged),
        withActionGroupSteps(
          withStageSteps(planPilot(base.body, system, rules)),
        ),
      ),
      maxTime,
    },
  );
  const reachedAt = (id: string) =>
    run.steps.find((s) => s.stepId === id)?.reachedAt;
  const planStages = run.events
    .filter((e) => e.kind === "stage")
    .map((e) => ({ t: e.t, text: e.text }));
  return { run, staged, reachedAt, planStages };
}

/** `lock throttle to 1. lock steering to up. stage.`, which then flies on. */
const ASCENT: Script = {
  throttle: true,
  steering: true,
  stagesAt: BEGINS_AT,
  willStageUntil: Number.POSITIVE_INFINITY,
};

describe("a boot script and the plan's Launch on the pad", () => {
  const launches = (stages: { text: string }[]) =>
    stages.filter((s) => s.text === "Launch");

  it("is left to a script that stages at once, which no stage of the plan's follows while it holds the controls", async () => {
    const { planStages, reachedAt, run } = await fly(ASCENT, launchOnly, 40);
    expect(planStages).toEqual([]);
    for (const id of ["up", "first", "ag1", "last"])
      expect(reachedAt(id), id).toBeDefined();
    expect(run.outcome.kind).toBe("flying");
  });

  it.each([
    ["after locking the controls", true],
    ["before locking anything", false],
  ])(
    "is left to a script that counts down %s and then stages",
    async (_when, locks) => {
      const { planStages, staged, reachedAt } = await fly(
        {
          throttle: true,
          steering: locks,
          stagesAt: 3,
          willStageUntil: Number.POSITIVE_INFINITY,
        },
        launchOnly,
        40,
      );
      expect(launches(planStages)).toEqual([]);
      expect(staged).toHaveLength(1);
      expect(reachedAt("up")).toBeGreaterThan(3);
    },
    120_000,
  );

  it.each([
    ["only the throttle", { throttle: true }],
    ["only the steering", { steering: true }],
  ])(
    "is pressed by the plan for a script that holds %s and never stages, the plan flying the other",
    async (_what, holds) => {
      const { planStages, reachedAt } = await fly(holds, launchOnly, 60);
      expect(launches(planStages)).toHaveLength(1);
      expect(reachedAt("up")).toBeDefined();
    },
    120_000,
  );

  it("is left to a script that holds only the steering and stages, the plan opening the throttle", async () => {
    const { planStages, reachedAt } = await fly(
      { steering: true, stagesAt: BEGINS_AT, willStageUntil: 5 },
      launchOnly,
      40,
    );
    expect(launches(planStages)).toEqual([]);
    expect(reachedAt("up")).toBeDefined();
  });

  it("is pressed by the plan for a script held on a condition, whatever it stages later", async () => {
    const { planStages, reachedAt } = await fly(
      { throttle: true },
      launchOnly,
      40,
    );
    expect(launches(planStages)).toHaveLength(1);
    expect(reachedAt("ag1")).toBeDefined();
  });

  it("is not made, and not marked done, while a script with a stage it never reaches runs on", async () => {
    const { planStages, reachedAt } = await fly(
      { willStageUntil: Number.POSITIVE_INFINITY },
      launchOnly,
      40,
    );
    expect(planStages).toEqual([]);
    expect(reachedAt("up")).toBeUndefined();
  });

  it("is flown on by the plan from where the script lets go, which stages the craft from then", async () => {
    const { planStages, reachedAt } = await fly(
      { ...ASCENT, willStageUntil: 1, letsGoAt: 2_000 },
      toOrbit,
      900,
    );
    expect(launches(planStages)).toEqual([]);
    expect(planStages.length).toBeGreaterThan(0);
    expect(planStages.every((e) => e.t > 20)).toBe(true);
    expect(reachedAt("orbit")).toBeDefined();
  });
});

describe("a plan step with only a script's steps before it", () => {
  const fired = {
    "action group": {
      id: "own",
      kind: "action-group",
      inputs: { group: 1, label: "", armed: "yes", when: "none" },
    },
    Stage: { id: "own", kind: "stage", inputs: {} },
  };

  it.each(Object.entries(fired))(
    "is flown on the pad where its kind is %s",
    async (_kind, step) => {
      const { reachedAt } = await fly({}, [boot, step as PlanStep], 5);

      expect(reachedAt("own")).toBeLessThan(1);
    },
    120_000,
  );

  const controls: [string, Script][] = [
    ["the steering", { steering: true }],
    ["the throttle", { throttle: true }],
    ["both", { steering: true, throttle: true }],
  ];
  it.each(
    controls.flatMap(([what, holds]) =>
      [...Object.values(fired), wait("own", 0.2)].map(
        (step) => [step.kind, what, holds, step] as const,
      ),
    ),
  )("is flown on the pad where its kind is %s and the script holds %s", async (_kind, _what, holds, step) => {
    const { reachedAt, run } = await fly(holds, [boot, step], 5);

    expect(reachedAt("own")).toBeLessThan(1);
    expect(run.events.filter((e) => e.step === "own" && e.tone)).toEqual([]);
  });

  it("flies a craft on from its Stage step while the script still holds the steering", async () => {
    const { planStages, reachedAt, run } = await fly(
      { steering: true, stallsAt: 1_000 },
      [boot, { id: "own", kind: "stage", inputs: {} }],
      30,
      [],
      solidOnly(),
    );
    expect(reachedAt("own")).toBeLessThan(1);
    expect(planStages).toHaveLength(1);
    expect(run.apex.altitude).toBeGreaterThan(1_000);
  });

  it("is waited on where it is an action group step with a reading still to cross its limit", async () => {
    const step: PlanStep = {
      id: "own",
      kind: "action-group",
      inputs: {
        group: 1,
        label: "",
        armed: "yes",
        when: "threshold",
        reading: "vessel.flight.altitudeAsl",
        op: ">=",
        limit: value("m", 500),
      },
    };

    const { reachedAt } = await fly(
      { throttle: true, stagesAt: BEGINS_AT, later: true },
      [boot, step, { id: "later", kind: "script", inputs: {} }],
      30,
    );

    expect(reachedAt("own")).toBeGreaterThan(1);
  });
});

describe("a plan stalled on a script with the craft on the ground", () => {
  const stalled: PlanStep[] = [
    boot,
    { id: "later", kind: "script", inputs: {} },
  ];

  it("ends the run, as nothing is left to move the craft", async () => {
    const { run } = await fly({ stallsAt: 2, later: true }, stalled, 600);

    expect(run.outcome.t).toBeLessThan(10);
  });

  it("ends the run where the script holds the throttle open with no engine lit", async () => {
    const { run } = await fly(
      { stallsAt: 2, later: true, throttle: true },
      stalled,
      600,
    );

    expect(run.outcome.t).toBeLessThan(10);
  });

  it.each([
    ["nothing after it", [boot]],
    [
      "a Land step after it",
      [boot, { id: "land", kind: "land", inputs: { on: "Kerbin" } }],
    ],
  ])("ends the run of a boot script with %s, which the craft never leaves the pad for", async (_what, steps: PlanStep[]) => {
    const { run, reachedAt } = await fly(
      { stallsAt: 2, steering: true },
      steps,
      600,
    );

    expect(run.outcome.t).toBeLessThan(10);
    expect(reachedAt("boot")).toBeDefined();
    expect(reachedAt("land")).toBeUndefined();
  });

  it("flies on where the script stalls after it lit engines that burn whatever the throttle is", async () => {
    const { run } = await fly(
      { stagesAt: BEGINS_AT, stallsAt: BEGINS_AT, steering: true },
      [boot],
      20,
      [],
      solidOnly(),
    );

    expect(run.apex.altitude - (run.track[0]?.altitude ?? 0)).toBeGreaterThan(
      50,
    );
  });

  it("flies on while a script is still going to stage", async () => {
    const { run } = await fly(
      { stallsAt: 2, later: true, willStageUntil: 60 },
      stalled,
      30,
    );

    expect(run.outcome.t).toBeGreaterThan(29);
  });
});

describe("a craft a script staged before the plan came to Launch", () => {
  const padWait = [boot, wait("hold", 10), up, wait("first", 5)];

  it.each([
    ["ends during a Wait on the pad", { stagesAt: 2, endsAt: 3 }, padWait],
    ["runs on through a Wait on the pad", { stagesAt: 2 }, padWait],
    [
      "ends before a Wait on the pad begins",
      { stagesAt: BEGINS_AT, endsAt: BEGINS_AT },
      padWait,
    ],
    ["stages as the plan comes to Launch", { stagesAt: BEGINS_AT }, launchOnly],
    [
      "stages at the plan's first look at Launch",
      { stagesAt: BEGINS_AT + 0.02 },
      launchOnly,
    ],
  ])(
    "is not staged again by the plan where the script %s",
    async (_what, script, steps) => {
      const { planStages, staged, reachedAt } = await fly(script, steps, 40);

      expect(staged).toHaveLength(1);
      expect(planStages).toEqual([]);
      expect(reachedAt("up")).toBeDefined();
    },
    120_000,
  );
});

describe("a craft a script staged and left before the plan came to Take off", () => {
  it("is not staged again by the plan", async () => {
    const { planStages, staged } = await fly(
      { stagesAt: BEGINS_AT, endsAt: BEGINS_AT },
      [boot, { id: "off", kind: "take-off", inputs: {} }],
      10,
    );

    expect(staged).toHaveLength(1);
    expect(planStages).toEqual([]);
  });
});

describe("a script that stops on an error while holding a control", () => {
  const failing = (errorsAt: number): Script => ({ ...ASCENT, errorsAt });

  it("leaves nobody to fly: no stage, no throttle, and no step that needs flying is reached", async () => {
    const { planStages, reachedAt, run } = await fly(failing(5), toOrbit, 900);
    expect(planStages).toEqual([]);
    expect(reachedAt("up")).toBeUndefined();
    expect(reachedAt("orbit")).toBeUndefined();
    /* Coasting from five seconds up, it is soon back on the ground. */
    expect(run.outcome.kind).toBe("impact");
    expect(run.outcome.t).toBeLessThan(60);
  });

  it("is not followed by a Stage step on the pad", async () => {
    const { planStages, reachedAt } = await fly(
      { steering: true, errorsAt: BEGINS_AT },
      [boot, { id: "drop", kind: "stage", inputs: {} }],
      10,
    );
    expect(planStages).toEqual([]);
    expect(reachedAt("drop")).toBeUndefined();
  });

  it("is not followed by a Launch press on the pad", async () => {
    const { planStages, reachedAt } = await fly(
      { throttle: true, errorsAt: BEGINS_AT },
      launchOnly,
      30,
    );
    expect(planStages).toEqual([]);
    expect(reachedAt("up")).toBeUndefined();
    expect(reachedAt("first")).toBeUndefined();
    expect(reachedAt("ag1")).toBeUndefined();
  });

  it("still lets a wait for a time end and the Action group after it fire, once every step before them is met", async () => {
    /* Launch is met at 200 m, a few seconds before the error. */
    const { reachedAt } = await fly(failing(8), launchOnly, 40);
    const up = reachedAt("up") as number;
    expect(up).toBeLessThan(8);
    expect(reachedAt("first")).toBeCloseTo(up + 5, 0);
    expect(reachedAt("ag1")).toBe(reachedAt("first"));
    expect(reachedAt("last")).toBeCloseTo(up + 10, 0);
  });

  /* A wait that observes the craft ends when what it watches for comes true, whoever flies, and a step that needs flying is still never met. */
  it("ends a wait on a condition once it comes true, and fires the Action group after it", async () => {
    const steps: PlanStep[] = [
      boot,
      up,
      { id: "apo", kind: "wait", inputs: { until: "apoapsis" } },
      {
        id: "ag1",
        kind: "action-group",
        inputs: { group: 1, label: "", armed: "yes", when: "none" },
      },
      {
        id: "orbit",
        kind: "reach-orbit",
        inputs: { body: "Kerbin", periapsis: value("km", 80) },
      },
    ];
    const { reachedAt, run } = await fly(failing(8), steps, 120);
    const apo = reachedAt("apo") as number;
    /* The apoapsis of the coast it was left on, not of the climb it was on when the wait began. */
    expect(Math.abs(apo - run.apex.t)).toBeLessThan(1);
    expect(reachedAt("ag1")).toBe(apo);
    expect(reachedAt("orbit")).toBeUndefined();
  });

  it("ends a wait a registered rule ends when the rule says so", async () => {
    const rule: WaitEndRule = {
      steps: new Set(["until-later"]),
      provider: { begin: () => ({ step: (s) => ({ done: s.t >= 12 }) }) },
    };
    const { reachedAt } = await fly(
      failing(8),
      [boot, up, { id: "later", kind: "until-later", inputs: {} }],
      40,
      [rule],
    );
    expect(reachedAt("later")).toBeCloseTo(12, 0);
  });
});

describe("a wait for a change of sphere once nobody flies", () => {
  it("ends as the craft is seen about another body", async () => {
    const base = munCraft();
    const run = planPilot(base.body, stockSystem(0)).begin(
      [{ id: "soi", kind: "wait", inputs: { until: "sphere change" } }],
      undefined,
      true,
    );
    const adrift = (t: number, body: string) =>
      ({ t, body, alongsideAbandoned: true }) as AlongsideState;

    await run.step(adrift(0, "Kerbin"));
    await run.step(adrift(10, "Kerbin"));
    expect(run.reached.has("soi")).toBe(false);
    await run.step(adrift(20, "Mun"));

    expect(run.reached.get("soi")).toBe(20);
  });
});

describe("a craft still held on the pad after a script's first stage", () => {
  /* Looked at as a craft is whose first stage lights the engines under launch clamps: staged, and not yet off the ground. */
  const held = (t: number, stage: number) =>
    ({
      t,
      stage,
      status: "prelaunch",
      altitude: 70,
      surfaceSpeed: 0,
      verticalSpeed: 0,
      availableThrust: 0,
      enginesAhead: true,
      clampsAhead: true,
      parachutesAhead: false,
      apoapsis: 0,
      periapsis: -600_000,
    }) as PilotState;

  const planRun = (script: Script, staged: number[]) =>
    handOver(
      bootScript(script, staged),
      planPilot(munCraft().body, stockSystem(0)),
    ).begin(launchOnly);

  /* Ignition on one stage and the clamps on the next, which a script that only holds the throttle presses neither of. */
  it("has Launch pressed again to let go of the clamps, under a script that holds a control and never stages", async () => {
    const run = planRun({ throttle: true }, []);

    await run.step(held(0, 3));
    await run.step(held(BEGINS_AT, 3));
    const ignition = await run.step(held(0.06, 3));
    const lit = { ...held(2, 2), availableThrust: 200 };
    const clamps = await run.step(lit);
    const away = await run.step({
      ...held(3, 1),
      availableThrust: 0,
      status: "flying",
    } as PilotState);

    expect(ignition.stage).toBe(1);
    expect(clamps.stage).toBe(1);
    /* Off the ground, the script's hold keeps the plan from staging on. */
    expect(away.stage ?? 0).toBe(0);
  });

  it("is not let go of the clamps by the plan while the script is going to stage", async () => {
    const staged: number[] = [];
    const run = planRun({ throttle: true, willStageUntil: 60 }, staged);

    await run.step(held(0, 3));
    await run.step(held(BEGINS_AT, 3));
    const lit = { ...held(2, 2), availableThrust: 200 };

    expect((await run.step(lit)).stage ?? 0).toBe(0);
  });

  it.each([
    ["Launch", launchOnly],
    [
      "Take off",
      [boot, { id: "off", kind: "take-off", inputs: {} } as PlanStep],
    ],
  ])("is not staged by the plan's %s, whatever the script waits on by then", async (_step, steps) => {
    const staged: number[] = [];
    const base = munCraft();
    const run = handOver(
      bootScript({ throttle: true, stagesAt: BEGINS_AT }, staged),
      planPilot(base.body, stockSystem(0)),
    ).begin(steps);

    await run.step(held(0, 3));
    await run.step(held(BEGINS_AT, 3));
    const next = await run.step(held(0.06, 2));

    expect(staged).toEqual([BEGINS_AT]);
    expect(next.stage ?? 0).toBe(0);
  });
});
