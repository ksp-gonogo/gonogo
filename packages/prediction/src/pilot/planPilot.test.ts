import { value } from "@ksp-gonogo/sitrep-sdk";
import { stockAero } from "../aero/stock";
import { predict } from "../predict";
import { simulate } from "../simulate";
import { recordedCraft } from "../test/fixtures";
import { keplerPaths } from "../testing/keplerPaths";
import type { PredictionInput, PredictionPlan } from "../types";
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
  it("scores each step it can fly by how many runs met it, and leaves out a step it cannot", async () => {
    const prediction = await predict(
      { ...recordedCraft(), plan: toOrbit },
      { paths: keplerPaths, batches: 1 },
    );
    expect(prediction?.pilot).toBe("plan");
    /*
     * 3,103 m/s of vacuum Δv falls short of an orbit. The craft tumbles and
     * tops out near 10 km, so two of these eight hands leave it under that.
     */
    expect(prediction?.feasibility).toMatchObject([
      { stepId: "up", met: 6, of: 8 },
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
  }, 60_000);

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

  it("never reaches an Action group step with no when, which nothing fires, and reaches one at its time after lift-off", async () => {
    const plan: PredictionPlan = {
      steps: [
        toOrbit.steps[0],
        { id: "now", kind: "action-group", inputs: { group: 2, when: "none" } },
        {
          id: "later",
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
    expect(reached("up")).toBeDefined();
    expect(reached("now")).toBeUndefined();
    expect(run?.steps.find((s) => s.stepId === "now")?.covered).toBe(false);
    expect(prediction?.feasibility.map((f) => f.stepId)).not.toContain("now");
    expect(
      run?.events.filter((e) => e.kind === "action").map((e) => e.text),
    ).toEqual(["Action group 3"]);
    expect(reached("later")).toBeGreaterThanOrEqual(50);
    expect(reached("later")).toBeLessThan(51);
  });

  it("fires an Action group step at its time while the craft is held in a wait, not when the wait ends", async () => {
    const plan: PredictionPlan = {
      steps: [
        ...toOrbit.steps.slice(0, 2),
        {
          id: "later",
          kind: "action-group",
          inputs: { group: 3, when: "time", after: value("s", 1_500) },
        },
        {
          id: "wait",
          kind: "wait-time",
          inputs: { duration: value("s", 3_000) },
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
    expect(reached("orbit")).toBeLessThan(1_500);
    expect(reached("later")).toBeCloseTo(1_500, 0);
    expect(reached("wait")).toBeCloseTo(reached("orbit") + 3_000, 0);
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
            limit: value("m", 76_700),
            sustain: value("s", 0),
            vantage: "scet",
          },
        },
        {
          id: "wait",
          kind: "wait-time",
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
      (x) => x.t > reached("orbit") && x.flight.altitudeAsl <= 76_700,
    );
    expect(Math.abs(fired - (altitudes[first]?.t ?? Number.NaN))).toBeLessThan(
      15,
    );
  });

  it("never reaches an Action group step at a time after lift-off that cannot be read, rather than firing it at lift-off", async () => {
    for (const after of [undefined, "soon"]) {
      const plan: PredictionPlan = {
        steps: [
          toOrbit.steps[0],
          {
            id: "unread",
            kind: "action-group",
            inputs: {
              group: 3,
              when: "time",
              ...(after === undefined ? {} : { after }),
            },
          },
        ],
      };
      const prediction = await predict(
        { ...recordedCraft(), plan },
        { paths: keplerPaths, batches: 0 },
      );
      const run = prediction?.runs[0];
      expect(
        run?.steps.find((s) => s.stepId === "unread")?.reachedAt,
      ).toBeUndefined();
      expect(run?.events.some((e) => e.kind === "action")).toBe(false);
    }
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
