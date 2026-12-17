import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "../aero/stock";
import { predict } from "../predict";
import { simulate } from "../simulate";
import { recordedCraft } from "../test/fixtures";
import { keplerPaths } from "../testing/keplerPaths";
import type { CraftPart, PredictionInput, PredictionPlan } from "../types";
import { planPilot } from "./planPilot";

const toOrbit: PredictionPlan = {
  steps: [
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
    { id: "mun", kind: "transfer", inputs: { to: "Mun" } },
  ],
};

/** The fixture craft at half thrust and with a far better engine than the game has, which holds its path and has the Δv for orbit. */
function capable(): Omit<PredictionInput, "plan"> {
  const base = recordedCraft();
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.map((p) =>
        p.engine
          ? {
              ...p,
              engine: {
                ...p.engine,
                thrustLimiter: 0.5,
                isp: [
                  { x: 0, y: 480 },
                  { x: 1, y: 375 },
                  { x: 6, y: 0.001 },
                ],
              },
            }
          : p,
      ),
    },
  };
}

describe("the plan pilot", () => {
  const clears11km = {
    ...toOrbit.steps[0],
    inputs: { ...toOrbit.steps[0].inputs, clearAltitude: value("m", 11_000) },
  };

  it("scores each step it can fly by how many runs met it, and leaves out a step it cannot", async () => {
    const prediction = await predict(
      {
        ...recordedCraft(),
        plan: { steps: [clears11km, ...toOrbit.steps.slice(1)] },
      },
      { paths: keplerPaths, batches: 1 },
    );
    expect(prediction?.pilot).toBe("plan");
    /*
     * 3,103 m/s of vacuum Δv falls short of an orbit. The craft tumbles and
     * tops out near 10 km, so two of these eight hands leave it under that.
     */
    expect(prediction?.feasibility).toMatchObject([
      { stepId: "up", met: 7, of: 8 },
      { stepId: "orbit", met: 0, of: 8 },
    ]);
    /* A plan flown by hand draws a hand for each run beside the air's forces. */
    expect(Object.keys(prediction?.runs[1].draws ?? {}).sort()).toEqual([
      "aero",
      "heading",
      "pitch",
      "throttle-timing",
    ]);
    for (const run of prediction?.runs ?? []) {
      expect(run.outcome.kind).toBe("impact");
      expect(run.steps.find((s) => s.stepId === "mun")).toEqual({
        stepId: "mun",
        covered: false,
        reachedAt: undefined,
      });
    }
    /* Nine flights to impact, all counted, which a shared two-core machine takes over 30 s for. */
  });

  it("flies a craft with the Δv for it into the orbit the plan asks for", async () => {
    const input = { ...capable(), plan: toOrbit };
    const run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body),
    });
    expect(run.outcome.kind).toBe("orbit");
    if (run.outcome.kind !== "orbit") return;
    expect(run.outcome.periapsis).toBeGreaterThanOrEqual(76_000);
    expect(run.outcome.apoapsis).toBeLessThan(100_000);
    expect(run.outcome.inclination).toBeLessThan(2);
    expect(run.steps[0].reachedAt).toBeLessThan(run.steps[1].reachedAt ?? 0);
    expect(run.events.map((e) => e.text)).toEqual([
      "Launch",
      "Engines cut at the target apoapsis",
      "Circularising",
      "Engines cut in orbit",
    ]);
    const last = run.samples[run.samples.length - 1];
    expect(last.flight.altitudeAsl).toBeGreaterThan(70_000);
    expect(last.dv.summary.totalDvVac).toBeGreaterThan(0);
  });

  it("closes the throttle late and holds the nose off the heading by the slack its hand is given", async () => {
    const input = { ...capable(), plan: toOrbit };
    const fly = (hand: { throttleDelay: number; headingError: number }) =>
      simulate(input, {
        paths: keplerPaths,
        aero: stockAero,
        pilot: planPilot(input.body),
        record: "track",
        hand: { stageDelay: 0, pitchError: 0, ...hand },
      });
    const steady = await fly({ throttleDelay: 0, headingError: 0 });
    const late = await fly({ throttleDelay: 1, headingError: 0 });
    const askew = await fly({ throttleDelay: 0, headingError: 3 });
    const cutAt = (run: typeof steady) =>
      run.events.find((e) => e.text === "Engines cut at the target apoapsis")
        ?.t ?? Number.NaN;
    expect(cutAt(late) - cutAt(steady)).toBeCloseTo(1, 1);
    if (
      steady.outcome.kind !== "orbit" ||
      late.outcome.kind !== "orbit" ||
      askew.outcome.kind !== "orbit"
    )
      throw new Error("a run did not reach orbit");
    expect(late.outcome.apoapsis).toBeGreaterThan(steady.outcome.apoapsis);
    expect(steady.outcome.inclination).toBeLessThan(0.5);
    expect(askew.outcome.inclination).toBeGreaterThan(2);
    /* A run flown for its track has no samples, and its track runs to its end. */
    expect(steady.samples).toHaveLength(0);
    expect(steady.track.at(-1)?.t).toBe(steady.outcome.t);
  });

  it("lets go of a launch clamp whose stage lights no engine once the engines are up, rather than holding the craft on the pad", async () => {
    const base = recordedCraft();
    const root = base.craft.parts[0];
    const input = {
      ...base,
      craft: {
        ...base.craft,
        parts: [
          ...base.craft.parts,
          {
            ...root,
            id: "clamp",
            parentId: root.id,
            launchClamp: true,
            stage: 0,
            engine: undefined,
            parachute: undefined,
          },
        ],
      },
      plan: { steps: [toOrbit.steps[0]] },
    };
    const run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body),
    });
    expect(run.stages.map((s) => s.t)).toHaveLength(2);
    expect(run.stages[1].t).toBeGreaterThan(1);
    expect(run.stages[1].t).toBeLessThan(3);
    expect(run.apex?.altitude).toBeGreaterThan(100);
  });

  it("drops the radial boosters once they are spent while the core engine still burns", async () => {
    const base = recordedCraft();
    const parts = base.craft.parts;
    const tank = parts.find((p) => p.id === "3889057004");
    const core = parts.find((p) => p.id === "768324343");
    const root = parts[0];
    if (!tank || !core) throw new Error("the fixture lost its tank or engine");
    const booster = (side: "left" | "right"): CraftPart[] => {
      const x = side === "left" ? -1.5 : 1.5;
      const [px, py, pz] = tank.position;
      return [
        {
          ...root,
          id: `decoupler-${side}`,
          parentId: tank.id,
          decoupler: true,
          crossfeed: false,
          stage: 1,
          resources: [],
          position: [px + x, py, pz],
          stackAttachments: [],
          parachute: undefined,
          engine: undefined,
        },
        {
          ...tank,
          id: `tank-${side}`,
          parentId: `decoupler-${side}`,
          stage: -1,
          position: [px + x, py, pz],
          stackAttachments: [
            { partId: `engine-${side}`, direction: [0, -1, 0] },
          ],
          resources: tank.resources.map((r) => ({
            ...r,
            amount: r.amount / 12,
            maxAmount: r.maxAmount / 12,
          })),
        },
        {
          ...core,
          id: `engine-${side}`,
          parentId: `tank-${side}`,
          stage: 2,
          position: [px + x, py - 2, pz],
          stackAttachments: [{ partId: `tank-${side}`, direction: [0, 1, 0] }],
        },
      ];
    };
    const input = {
      ...base,
      craft: {
        ...base.craft,
        parts: [
          ...parts.map((p) => (p.id === core.id ? { ...p, stage: 2 } : p)),
          ...booster("left"),
          ...booster("right"),
        ],
      },
      plan: { steps: [toOrbit.steps[0]] },
    };
    const run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body),
    });
    const drop = run.stages.find((s) => s.dropped.includes("tank-left"));
    expect(drop?.dropped).toEqual(
      expect.arrayContaining(["decoupler-left", "tank-left", "engine-left"]),
    );
    expect(drop?.dropped).toEqual(
      expect.arrayContaining(["decoupler-right", "tank-right", "engine-right"]),
    );
    expect(drop?.dropped).not.toContain(core.id);
    const before = run.samples.filter((s) => s.t < (drop?.t ?? 0)).at(-1);
    expect(before?.propulsion.currentThrust).toBeGreaterThan(0);
    const after = run.samples.find((s) => s.t > (drop?.t ?? 0) + 1);
    expect(after?.propulsion.currentThrust).toBeGreaterThan(0);
  });

  it("stops asking anything of the craft once a plan that ends at its launch is flown", async () => {
    const input = {
      ...recordedCraft(),
      plan: { steps: [toOrbit.steps[0]] },
    };
    const run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body),
    });
    const cut = run.events.find((e) => e.kind === "throttle");
    expect(cut?.text).toBe("Engines cut at the end of the plan");
    const after = run.samples.find((s) => s.t > (cut?.t ?? 0) + 1);
    expect(after?.propulsion.currentThrust).toBe(0);
    expect(after?.propulsion.totalMass).toBeGreaterThan(2.5);
    expect(run.outcome.kind).toBe("impact");
  });

  it("leaves a craft with no plan on the pad", async () => {
    const input = { ...recordedCraft(), plan: { steps: [] } };
    const run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body),
    });
    expect(run.outcome.kind).toBe("flying");
    expect(run.stages).toHaveLength(0);
    expect(run.apex.altitude).toBeCloseTo(input.launch.altitude, 3);
  });

  it("fires an Action group step at its reading, carries on, and says the group changes nothing on the craft", async () => {
    const plan: PredictionPlan = {
      steps: [
        toOrbit.steps[0],
        {
          id: "fairing",
          kind: "action-group",
          inputs: {
            group: 1,
            label: "Fairing",
            when: "threshold",
            reading: "vessel.flight.altitudeAsl",
            op: ">=",
            limit: value("m", 5_000),
            sustain: value("s", 0),
            vantage: "scet",
          },
        },
      ],
    };
    const prediction = await predict(
      { ...recordedCraft(), plan },
      { paths: keplerPaths, batches: 0 },
    );
    expect(prediction?.gaps).toContain("action-groups");
    const run = prediction?.runs[0];
    const fired = run?.events.find((e) => e.kind === "action");
    expect(fired?.text).toBe("Fairing");
    const sample = run?.samples.find((s) => s.t >= (fired?.t ?? 0));
    expect(sample?.flight.altitudeAsl).toBeGreaterThanOrEqual(5_000);
    expect(
      run?.steps.find((s) => s.stepId === "fairing")?.reachedAt,
    ).toBeCloseTo(fired?.t ?? Number.NaN, 5);
  });

  it("fires an Action group step with nothing more to wait for the moment the step before it is reached, Advisory or armed alike", async () => {
    const plan: PredictionPlan = {
      steps: [
        toOrbit.steps[0],
        { id: "now", kind: "action-group", inputs: { group: 2, when: "none" } },
        {
          id: "next",
          kind: "action-group",
          inputs: { group: 3, armed: "yes", when: "none" },
        },
      ],
    };
    const prediction = await predict(
      { ...recordedCraft(), plan },
      { paths: keplerPaths, batches: 0 },
    );
    const run = prediction?.runs[0];
    const reached = (id: string) =>
      run?.steps.find((s) => s.stepId === id)?.reachedAt;
    expect(reached("up")).toBeDefined();
    expect(reached("now")).toBe(reached("up"));
    expect(reached("next")).toBe(reached("now"));
    expect(
      run?.events.filter((e) => e.kind === "action").map((e) => e.text),
    ).toEqual(["Action group 2", "Action group 3"]);
  });

  it("holds an Action group step after a wait until the wait has ended", async () => {
    const plan: PredictionPlan = {
      steps: [
        ...toOrbit.steps.slice(0, 2),
        {
          id: "wait",
          kind: "wait",
          inputs: { duration: value("s", 3_000) },
        },
        { id: "after", kind: "action-group", inputs: { group: 3 } },
      ],
    };
    const prediction = await predict(
      { ...capable(), plan },
      { paths: keplerPaths, batches: 0 },
    );
    const run = prediction?.runs[0];
    const reached = (id: string) =>
      run?.steps.find((s) => s.stepId === id)?.reachedAt ?? Number.NaN;
    expect(reached("wait")).toBeCloseTo(reached("orbit") + 3_000, 0);
    expect(reached("after")).toBeGreaterThanOrEqual(reached("wait"));
    expect(reached("after")).toBeLessThan(reached("wait") + 15);
  });

  it("fires an Action group step at its reading while the craft is held in a wait, at the first sample that meets it", async () => {
    const plan: PredictionPlan = {
      steps: [
        ...toOrbit.steps.slice(0, 2),
        {
          id: "low",
          kind: "action-group",
          inputs: {
            group: 3,
            when: "threshold",
            reading: "vessel.flight.altitudeAsl",
            op: "<=",
            limit: value("m", 77_000),
            sustain: value("s", 0),
            vantage: "scet",
          },
        },
        {
          id: "wait",
          kind: "wait",
          inputs: { duration: value("s", 4_000) },
        },
      ],
    };
    const prediction = await predict(
      { ...capable(), plan },
      { paths: keplerPaths, batches: 0 },
    );
    const run = prediction?.runs[0];
    const reached = (id: string) =>
      run?.steps.find((s) => s.stepId === id)?.reachedAt ?? Number.NaN;
    const fired = reached("low");
    expect(fired).toBeLessThan(reached("wait") - 1_000);
    const altitudes = run?.samples ?? [];
    const first = altitudes.findIndex(
      (x) => x.t > reached("orbit") && x.flight.altitudeAsl <= 77_000,
    );
    expect(Math.abs(fired - (altitudes[first]?.t ?? Number.NaN))).toBeLessThan(
      15,
    );
  });

  it("reads a step saved to fire at a time after lift-off as waiting for nothing more", async () => {
    const plan: PredictionPlan = {
      steps: [
        toOrbit.steps[0],
        {
          id: "old",
          kind: "action-group",
          inputs: { group: 3, when: "time", after: value("s", 50) },
        },
      ],
    };
    const prediction = await predict(
      { ...recordedCraft(), plan },
      { paths: keplerPaths, batches: 0 },
    );
    const run = prediction?.runs[0];
    const reached = (id: string) =>
      run?.steps.find((s) => s.stepId === id)?.reachedAt;
    expect(reached("old")).toBe(reached("up"));
  });

  it("stages on to the parachute on the way down from a plan that ends at its launch, and comes down under it", async () => {
    const craft = recordedCraft();
    const chute = craft.craft.parts.find((p) => p.parachute);
    if (!chute) throw new Error("the fixture craft has no parachute");
    const input: PredictionInput = {
      ...craft,
      plan: {
        steps: [
          {
            id: "up",
            kind: "launch",
            inputs: {
              heading: value("°", 90),
              clearAltitude: value("m", 5_000),
            },
          },
        ],
      },
    };
    const run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body),
    });
    expect(run.events.map((e) => e.text)).toEqual([
      "Launch",
      "Engines cut at the end of the plan",
      "Stage",
    ]);
    /* Staged once the craft is past its highest point, never on the way up. */
    const staged = run.stages[run.stages.length - 1];
    expect(staged.activated).toContain(chute.id);
    expect(staged.t).toBeGreaterThan(run.apex.t);
    expect(run.outcome.kind).toBe("impact");
    if (run.outcome.kind !== "impact") return;
    // Under one canopy with most of its propellant unburnt. Without the canopy it comes down at over 100 m/s.
    expect(run.outcome.speed).toBeLessThan(20);
  });

  it("stages on to the parachute when the engines run dry short of the orbit the plan asks for", async () => {
    const craft = recordedCraft();
    const chute = craft.craft.parts.find((p) => p.parachute);
    if (!chute) throw new Error("the fixture craft has no parachute");
    const input = { ...craft, plan: toOrbit };
    const run = await simulate(input, {
      paths: keplerPaths,
      aero: stockAero,
      pilot: planPilot(input.body),
    });
    const staged = run.stages[run.stages.length - 1];
    expect(staged.activated).toContain(chute.id);
    expect(staged.t).toBeGreaterThan(run.apex.t);
  });
});
