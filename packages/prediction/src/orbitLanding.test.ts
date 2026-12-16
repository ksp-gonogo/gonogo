import { readFileSync } from "node:fs";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { predict } from "./predict";
import { recordedCraft, twoStageCraft } from "./test/fixtures";
import { inOrbit } from "./test/inOrbit";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput, PredictionRun } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const KERBIN_RADIUS = 600_000;
const MUN_RADIUS = 200_000;

const landOn = (body: string): PlanStep => ({
  id: "land",
  kind: "land",
  inputs: { on: body },
});

/** The recorded Kerbal X on the pad, with a launch and an orbit of Kerbin and then `after`. */
function kerbalX(...after: PlanStep[]): PredictionInput {
  const { ut, ...craft } = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/kerbal-x-mun.input.json", import.meta.url),
      "utf8",
    ),
  );
  return {
    ...craft,
    system: stockSystem(ut),
    plan: { steps: [...craft.plan.steps.slice(0, 2), ...after] },
  };
}

/** The recorded two-stage craft with two of the single-stage craft's parachute on its probe core, staged last, its first stage made able to reach orbit with propellant to spare, and every part surviving the ground at 20 m/s. */
function twoStageWithParachutes(steps: PlanStep[]): PredictionInput {
  const base = twoStageCraft();
  const chute = recordedCraft().craft.parts.find((p) => p.parachute);
  const root = base.craft.parts.find((p) => p.parentId === null);
  if (!chute || !root) throw new Error("no parachute or no root part");
  const parts = base.craft.parts.map((p) => ({
    ...p,
    crashTolerance: 20,
    stage: p.stage < 0 ? p.stage : p.stage + 1,
    resources:
      p.name === "fuelTank.long"
        ? p.resources.map((r) => ({
            ...r,
            amount: r.amount * 8,
            maxAmount: r.maxAmount * 8,
          }))
        : p.resources,
    engine:
      p.engine && p.name === "liquidEngine2.v2"
        ? { ...p.engine, maxThrust: p.engine.maxThrust * 3 }
        : p.engine,
  }));
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: [
        ...parts,
        ...["chute-1", "chute-2"].map((id) => ({
          ...chute,
          crashTolerance: 20,
          id,
          parentId: root.id,
          stage: 0,
        })),
      ],
    },
    system: stockSystem(77_560),
    plan: { steps },
  };
}

async function flown(input: PredictionInput) {
  const prediction = await predict(input, { paths: keplerPaths, batches: 0 });
  if (!prediction) throw new Error("cancelled");
  const run: PredictionRun = prediction.runs[prediction.centre];
  const land = run.steps.find((s) => s.stepId === "land");
  return { run, land };
}

const burnsOf = (run: PredictionRun) =>
  run.events.filter((e) => e.text.startsWith("Deorbit burn"));

/** The m/s a burn against the craft's motion takes, at `r` metres from Kerbin's centre on an orbit nearly a circle, to bring its periapsis down to `wanted`. */
function deorbitCost(r: number, sma: number, wanted: number) {
  const speed = (axis: number) => Math.sqrt(KERBIN_MU * (2 / r - 1 / axis));
  return speed(sma) - speed((r + KERBIN_RADIUS + wanted) / 2);
}

describe("a landing on the body the craft orbits", () => {
  it("is met from a launch and an orbit, by a burn into the air and the parachutes", async () => {
    const { run, land } = await flown(kerbalX(landOn("Kerbin")));
    expect(run.steps.map((s) => s.covered)).toEqual([true, true, true]);
    expect(burnsOf(run).map((e) => e.text)).toEqual(["Deorbit burn at Kerbin"]);
    expect(run.outcome.kind).toBe("impact");
    expect(land?.reachedAt).toBe(run.outcome.t);
    expect(run.parachutes?.some((p) => p.state === "deployed")).toBe(true);
  }, 120_000);

  it("uses the burn's Δv alone, not the propellant dropped before the air", async () => {
    const { run, land } = await flown(kerbalX(landOn("Kerbin")));
    const burn = burnsOf(run)[0];
    const from = run.samples.filter((s) => s.t <= burn.t).at(-1);
    if (!from) throw new Error("no orbit");
    const cost = deorbitCost(
      KERBIN_RADIUS + from.flight.altitudeAsl,
      from.orbit.sma,
      35_000,
    );
    const orbited = run.steps[1].dvLeft ?? Number.NaN;
    expect(orbited - (land?.dvLeft ?? Number.NaN)).toBeGreaterThan(1_000);
    expect(Math.abs((land?.dvUsed ?? Number.NaN) - cost)).toBeLessThan(5);
  }, 120_000);

  it("uses the burn's Δv alone in every drawn run, where a stage with propellant left is dropped as the burn ends", async () => {
    const steps = [...kerbalX().plan.steps, landOn("Kerbin")];
    const prediction = await predict(twoStageWithParachutes(steps), {
      paths: keplerPaths,
      batches: 1,
    });
    const [, orbited, landed] = prediction?.feasibility ?? [];
    expect(landed?.dvLeftAtStart?.median).toBeCloseTo(
      orbited?.dvLeft?.median ?? Number.NaN,
      6,
    );
    const used = prediction?.runs.map((run) => run.steps[2].dvUsed);
    expect(used?.length).toBeGreaterThan(2);
    for (const dv of used ?? []) {
      /* A drawn run's pilot is late to cut the engines, into orbit and out of it, which costs tens of m/s on this craft. The stage it drops holds over a thousand. */
      expect(dv).toBeGreaterThan(20);
      expect(dv).toBeLessThan(200);
    }
  }, 300_000);

  it("is flown after the waits the plan puts in orbit", async () => {
    const wait: PlanStep = {
      id: "hold",
      kind: "wait",
      inputs: { until: "time elapsed", duration: value("s", 600) },
    };
    const { run, land } = await flown(kerbalX(wait, landOn("Kerbin")));
    const held = run.steps.find((s) => s.stepId === "hold")?.reachedAt;
    expect(held).toBeDefined();
    expect(burnsOf(run)[0]?.t).toBeGreaterThanOrEqual(held as number);
    expect(land?.reachedAt).toBe(run.outcome.t);
  }, 120_000);

  it("is flown from an orbit the craft is already in, and not met with no parachute", async () => {
    const { run, land } = await flown(inOrbit([landOn("Kerbin")]));
    expect(land?.covered).toBe(true);
    expect(burnsOf(run)).toHaveLength(1);
    expect(run.outcome.kind).toBe("impact");
    expect(land?.reachedAt).toBeUndefined();
  }, 120_000);

  it("is left unflown from flight while a launch or an orbit before it is still to do", async () => {
    const { run, land } = await flown(
      inOrbit([
        {
          id: "orbit",
          kind: "reach-orbit",
          inputs: { body: "Kerbin", periapsis: value("m", 200_000) },
        },
        landOn("Kerbin"),
      ]),
    );
    expect(land?.covered).toBe(false);
    expect(burnsOf(run)).toEqual([]);
  }, 120_000);

  it("is flown on its engines where the body has no air", async () => {
    const craft = inOrbit([landOn("Mun")]);
    const mun = craft.system?.bodies.find((b) => b.name === "Mun");
    if (!mun) throw new Error("no Mun");
    const radius = MUN_RADIUS + 20_000;
    const { run, land } = await flown({
      ...craft,
      body: {
        name: "Mun",
        radius: mun.radius,
        mu: mun.mu,
        rotationPeriod: 138_984.37657447575,
      },
      start: {
        position: [radius, 0, 0],
        velocity: [0, Math.sqrt(mun.mu / radius), 0],
        stage: 1,
      },
    });
    expect(burnsOf(run).map((e) => e.text)).toEqual(["Deorbit burn at Mun"]);
    expect(run.outcome.kind).toBe("impact");
    expect(land?.reachedAt).toBeDefined();
    if (run.outcome.kind === "impact")
      expect(run.outcome.speed).toBeLessThan(6);
    expect(land?.dvUsed).toBeGreaterThan(500);
  }, 120_000);
});
