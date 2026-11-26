import { value, type WaitEnd } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "./aero/stock";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const UT = 77_560;
const ORBIT_RADIUS = 600_000 + 100_000;
const DECOUPLER = "3575096243";

/** The fixture craft's upper stage alone in a circular 100 km orbit of Kerbin, with `steps` as its plan. */
function inOrbit(steps: PredictionInput["plan"]["steps"]): PredictionInput {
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
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.filter((p) => !below.has(p.id)),
    },
    system: stockSystem(UT),
    start: {
      position: [ORBIT_RADIUS, 0, 0],
      velocity: [0, Math.sqrt(KERBIN_MU / ORBIT_RADIUS), 0],
      stage: 1,
    },
    plan: { steps },
  };
}

/** A rule that is done once the run is `after` seconds old, asking again every `every` seconds, and gives a mark at the half. */
const after: WaitEnd = {
  begin: (step) => {
    const at = Number(step.inputs.after);
    let marked = false;
    return {
      step: (s) => {
        const half = !marked && s.t >= at / 2;
        if (half) marked = true;
        return {
          done: s.t >= at,
          holdFor: 60,
          ...(half
            ? {
                notes: [
                  {
                    t: s.t,
                    text: "Half",
                    quantity: { magnitude: 50, unit: "%" },
                  },
                ],
              }
            : {}),
        };
      },
    };
  },
};

const fly = (input: PredictionInput, rule: WaitEnd = after) =>
  simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: planPilot(input.body, input.system, [
      { steps: new Set(["scan"]), provider: rule },
    ]),
    waitKinds: new Set(["scan"]),
  });

describe("a step ended by a registered rule", () => {
  it("holds the craft on its orbit until the rule says it is done, and reaches the step then", async () => {
    const run = await fly(
      inOrbit([{ id: "s", kind: "scan", inputs: { after: 3_000 } }]),
    );
    const reached = run.steps.find((s) => s.stepId === "s")?.reachedAt;
    expect(reached).toBeGreaterThanOrEqual(3_000);
    expect(reached).toBeLessThan(3_100);
    expect(run.events.find((e) => e.text === "Half")).toMatchObject({
      kind: "action",
      quantity: { magnitude: 50, unit: "%" },
    });
  });

  it("flies the rule's waits one after another", async () => {
    const run = await fly(
      inOrbit([
        { id: "a", kind: "scan", inputs: { after: 1_000 } },
        { id: "b", kind: "wait-time", inputs: { duration: value("s", 500) } },
      ]),
    );
    const a = run.steps.find((s) => s.stepId === "a")?.reachedAt ?? 0;
    const b = run.steps.find((s) => s.stepId === "b")?.reachedAt ?? 0;
    expect(a).toBeGreaterThanOrEqual(1_000);
    expect(b - a).toBeGreaterThanOrEqual(499);
  });

  it("answers with a promise when the rule asks something outside the worker", async () => {
    const slow: WaitEnd = {
      begin: () => ({
        step: async (s) => ({ done: s.t >= 600, holdFor: 60 }),
      }),
    };
    const run = await fly(
      inOrbit([{ id: "s", kind: "scan", inputs: {} }]),
      slow,
    );
    expect(
      run.steps.find((s) => s.stepId === "s")?.reachedAt,
    ).toBeGreaterThanOrEqual(600);
  });

  it("ends the plan with a note when the rule never says done", async () => {
    const never: WaitEnd = {
      begin: () => ({ step: () => ({ done: false, holdFor: 3_600 }) }),
    };
    const run = await fly(
      inOrbit([{ id: "s", kind: "scan", inputs: {} }]),
      never,
    );
    expect(run.steps.find((s) => s.stepId === "s")?.reachedAt).toBeUndefined();
    expect(run.events.some((e) => e.text === "The wait does not end")).toBe(
      true,
    );
  });

  it("asks the provider for a path about once an hour of the coast, however often the rule looks", async () => {
    const often: WaitEnd = {
      begin: () => ({ step: () => ({ done: false, holdFor: 15 }) }),
    };
    const input = inOrbit([
      { id: "s", kind: "scan", inputs: {} },
      { id: "after", kind: "scan", inputs: {} },
    ]);
    let requests = 0;
    const run = await simulate(input, {
      paths: {
        paths: (asks) => {
          requests += 1;
          return keplerPaths.paths(asks);
        },
      },
      aero: stockAero,
      pilot: planPilot(input.body, input.system, [
        { steps: new Set(["scan"]), provider: often },
      ]),
      waitKinds: new Set(["scan"]),
    });
    expect(run.steps.find((s) => s.stepId === "s")?.reachedAt).toBeUndefined();
    expect(
      run.steps.find((s) => s.stepId === "after")?.reachedAt,
    ).toBeUndefined();
    expect(run.events.at(-1)).toMatchObject({
      text: "The wait does not end",
      step: "s",
    });
    /* The step is given up 72 hours after it began. */
    expect(requests).toBeLessThan(100);
  });
});

describe("a scanner that draws charge only through the scan step", () => {
  const PROBE = "236635546";
  const model = {
    id: "test.scanner",
    resources: [
      {
        partId: PROBE,
        resource: "ElectricCharge",
        perSecond: -1,
        when: { kind: "plan-step" as const, stepKind: "scan" },
      },
    ],
    conditions: [
      {
        id: "scanner-stops",
        resource: "ElectricCharge",
        atOrBelow: 0,
        supplyBelow: 0.9,
        effects: ["no-scan" as const],
        mark: "Scanners stop",
      },
    ],
  };

  it("draws nothing before the step, and the rule sees no-scan once the charge is gone", async () => {
    const seen: { t: number; scanning: boolean }[] = [];
    const watch: WaitEnd = {
      begin: () => ({
        step: (s) => {
          seen.push({ t: s.t, scanning: !s.effects.includes("no-scan") });
          return { done: s.t >= 1_500, holdFor: 30 };
        },
      }),
    };
    const input = {
      ...inOrbit([
        { id: "w", kind: "wait-time", inputs: { duration: value("s", 500) } },
        { id: "s", kind: "scan", inputs: {} },
      ]),
      models: [model],
    };
    await fly(input, watch);
    const first = seen.find((x) => !x.scanning);
    expect(seen[0].t).toBeGreaterThanOrEqual(500);
    /* The craft holds about 220 units of charge and the scanner draws 1 a second from the step's start. */
    expect(first?.t).toBeGreaterThan(500 + 215);
    expect(first?.t).toBeLessThan(500 + 215 + 60);
  });

  it("carries the rule's own reason for not ending, with the step it is for", async () => {
    const cannot: WaitEnd = {
      begin: () => ({
        step: () => ({ done: false, cannotEnd: "No scanner of this type" }),
      }),
    };
    const run = await fly(
      inOrbit([{ id: "s", kind: "scan", inputs: {} }]),
      cannot,
    );
    expect(
      run.events.find((e) => e.text === "No scanner of this type"),
    ).toMatchObject({
      kind: "note",
      step: "s",
    });
    expect(run.steps.find((x) => x.stepId === "s")?.unknown).toBeUndefined();
  });

  it("marks the step not known when the rule could not end for want of something it could not read", async () => {
    const unread: WaitEnd = {
      begin: () => ({
        step: () => ({
          done: false,
          cannotEnd: "Surveyor has published no coverage of Kerbin",
          unknown: true as const,
        }),
      }),
    };
    const run = await fly(
      inOrbit([
        { id: "w", kind: "wait-time", inputs: { duration: value("s", 100) } },
        { id: "s", kind: "scan", inputs: {} },
      ]),
      unread,
    );
    expect(run.steps.find((x) => x.stepId === "s")?.unknown).toBe(true);
    expect(run.steps.find((x) => x.stepId === "w")?.unknown).toBeUndefined();
    expect(
      run.events.find((e) => e.text.startsWith("Surveyor has published")),
    ).toMatchObject({ step: "s", unknown: true });
  });
});

describe("a scanner that stops itself for want of charge in the middle of the scan", () => {
  const PROBE = "236635546";
  const model = {
    id: "test.scanner-device",
    switches: [
      {
        id: "scanner",
        partId: PROBE,
        label: "Scanner",
        initially: true,
        stopsWhenShort: {
          resource: "ElectricCharge",
          stopsAtOrBelow: 0,
          restartsAtShare: 0.9,
        },
      },
    ],
    resources: [
      {
        partId: PROBE,
        resource: "ElectricCharge",
        perSecond: -1,
        switch: "scanner",
        when: { kind: "plan-step" as const, stepKind: "scan" },
      },
    ],
  };

  it("lists the stretch it was on as ending where it stopped, inside the scan's span, and no later one", async () => {
    const watch: WaitEnd = {
      begin: () => ({
        step: (s) => ({ done: s.t >= 1_500, holdFor: 30 }),
      }),
    };
    const input = {
      ...inOrbit([
        { id: "w", kind: "wait-time", inputs: { duration: value("s", 500) } },
        { id: "s", kind: "scan", inputs: {} },
      ]),
      models: [model],
    };
    const run = await fly(input, watch);
    const [device] = run.devices ?? [];
    expect(device?.id).toBe("scanner");
    expect(device?.unknownFrom).toBeUndefined();
    /* The craft holds about 220 units and the scanner draws 1 a second from the step's start, so it stops about 220 s into the scan, which began at 500 s. */
    const first = device?.on[0];
    expect(first?.from).toBe(0);
    expect(first?.to).toBeGreaterThan(500 + 210);
    expect(first?.to).toBeLessThan(500 + 215 + 60);
    expect(device?.on.length).toBe(1);
  });
});

describe("a timed wait whose time cannot be read", () => {
  it("does not end, rather than ending at once, whether its duration is missing or is not a quantity", async () => {
    const unread: PlanStep["inputs"][] = [{}, { duration: "soon" }];
    for (const inputs of unread) {
      const run = await fly(inOrbit([{ id: "w", kind: "wait-time", inputs }]));
      expect(run.steps.find((s) => s.stepId === "w")?.reachedAt).toBe(
        undefined,
      );
      expect(
        run.events.find((e) => e.text === "The wait does not end"),
      ).toMatchObject({ step: "w" });
    }
  });
});

describe("a wait for a phase angle to a body whose place is not known", () => {
  it("marks the step not known, rather than reading the angle as 0°", async () => {
    const input = inOrbit([
      {
        id: "p",
        kind: "wait-phase",
        inputs: { to: "Minmus", angle: value("°", 110) },
      },
    ]);
    const system = stockSystem(UT);
    const run = await fly({
      ...input,
      system: {
        ...system,
        bodies: [
          ...system.bodies,
          {
            name: "Minmus",
            index: system.bodies.length,
            parent: "Kerbin",
            radius: 60_000,
            mu: 1_765_800_000,
            soi: 2_247_428,
            atmosphere: null,
          },
        ],
      },
    });
    expect(run.steps.find((s) => s.stepId === "p")).toMatchObject({
      unknown: true,
    });
    expect(
      run.events.find(
        (e) => e.text === "The phase angle to Minmus is not known",
      ),
    ).toMatchObject({ step: "p", unknown: true });
  });
});
