// @vitest-environment node

import { type Pilot, type PlanStep, predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { predictionInput } from "./editorAdapter";
import { editorReadings } from "./editorFixture";
import { parachuteCount, summariseLanding } from "./planningLanding";

const steps: PlanStep[] = [
  {
    id: "up",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
  },
];

/** Lights the first stage, burns for 25 s and arms every parachute from `at`, as a script's `CHUTES ON` does. */
const armsParachutesAt = (at: number): Pilot => ({
  id: "arms-parachutes",
  begin() {
    let staged = false;
    return {
      step(s) {
        const stage = staged ? {} : { stage: 1 };
        staged = true;
        return {
          throttle: s.t < 25 ? 1 : 0,
          ...stage,
          ...(s.t >= at ? { parachutes: true } : {}),
        };
      },
      reached: new Map(),
      covers: new Set(),
      events: [],
      finished: false,
      error: undefined,
    };
  },
});

async function flown(name: "editor-scripted-launch" | "editor-two-stage") {
  const { craft, parts, physics, launch, body } = editorReadings(name);
  const input = predictionInput(craft, parts, physics, launch, body, steps);
  if (typeof input === "string") throw new Error(input);
  const prediction = await predict(input, { paths: keplerSource, batches: 0 });
  if (!prediction) throw new Error("cancelled");
  return {
    chutes: input.craft.parts.filter((p) => p.parachute),
    run: prediction.runs[prediction.centre],
  };
}

describe("a plan flown from the vehicle editor, on the way down", () => {
  it("stages on to the parachute of the one-stage craft, which comes down under it", async () => {
    const { chutes, run } = await flown("editor-scripted-launch");
    expect(chutes).toHaveLength(1);
    const after = run.stages.filter((m) => m.t > run.apex.t);
    expect(after.flatMap((m) => m.activated)).toContain(chutes[0].id);
    expect(run.outcome.kind).toBe("impact");
    if (run.outcome.kind !== "impact") return;
    // Under one canopy with most of its propellant unburnt.
    expect(run.outcome.speed).toBeLessThan(20);
  }, 60_000);

  it("stages nothing on the two-stage craft, which carries no parachute", async () => {
    const { chutes, run } = await flown("editor-two-stage");
    expect(chutes).toHaveLength(0);
    expect(run.stages.filter((m) => m.t > run.apex.t)).toHaveLength(0);
    expect(run.outcome.kind).toBe("impact");
  }, 60_000);

  it("reports the opening of a parachute a pilot armed with no stage firing", async () => {
    const { craft, parts, physics, launch, body } = editorReadings(
      "editor-scripted-launch",
    );
    const input = predictionInput(craft, parts, physics, launch, body, []);
    if (typeof input === "string") throw new Error(input);
    const prediction = await predict(input, {
      paths: keplerSource,
      batches: 0,
      pilot: armsParachutesAt(30),
    });
    if (!prediction) throw new Error("cancelled");
    const run = prediction.runs[prediction.centre];
    expect(run.stages.filter((m) => m.t > 1)).toHaveLength(0);
    if (run.outcome.kind !== "impact") throw new Error(run.outcome.kind);
    expect(run.outcome.speed).toBeGreaterThan(10);
    expect(run.outcome.speed).toBeLessThan(20);

    const chutes = summariseLanding(run, [], 1).chutes;
    expect(chutes?.count).toBe(1);
    expect(chutes?.semiDeployed?.t).toBeGreaterThanOrEqual(29);
    expect(chutes?.deployed?.t).toBeGreaterThan(chutes?.semiDeployed?.t ?? 0);
    expect(chutes?.deployed?.altitude).toBeLessThan(1_500);
  }, 60_000);

  it("comes down under a canopy that drags by its own area, and counts it as a parachute", async () => {
    const flownWith = async (canopies: unknown) => {
      const { craft, parts, physics, launch, body } = editorReadings(
        "editor-scripted-launch",
      );
      const own = physics.parts.map((p) =>
        p.parachute ? { ...p, parachute: null, canopies } : p,
      ) as typeof physics.parts;
      const input = predictionInput(
        craft,
        parts,
        { ...physics, parts: own },
        launch,
        body,
        steps,
      );
      if (typeof input === "string") throw new Error(input);
      const prediction = await predict(input, {
        paths: keplerSource,
        batches: 0,
      });
      if (!prediction) throw new Error("cancelled");
      const run = prediction.runs[prediction.centre];
      if (run.outcome.kind !== "impact") throw new Error(run.outcome.kind);
      const count = parachuteCount(input.craft.parts);
      return { count, run, speed: run.outcome.speed };
    };

    const none = await flownWith(null);
    expect(none.count).toBe(0);
    expect(none.speed).toBeGreaterThan(100);

    const openArea = 336.54;
    const under = await flownWith([
      {
        dragCoefficient: 1,
        partOpenArea: 0.5027,
        openArea,
        partOpenSeconds: 2,
        openSeconds: 6,
        minAirPressureToOpen: 0.04,
        opensBelow: null,
        deployAltitude: 2_500,
        cutAltitude: null,
        delaySeconds: 0,
        descendingOnly: false,
      },
    ]);
    expect(under.count).toBe(1);
    const end = under.run.samples.at(-1);
    if (!end) throw new Error("no samples");
    const weight = end.propulsion.totalMass * 1_000 * 9.81;
    const settled = Math.sqrt(
      (2 * weight) / (end.flight.atmDensity * openArea),
    );
    expect(under.speed / settled).toBeCloseTo(1, 1);
    const landing = summariseLanding(under.run, [], under.count);
    expect(landing.chutes?.deployed?.altitude).toBeLessThanOrEqual(2_500);
  }, 60_000);
});
