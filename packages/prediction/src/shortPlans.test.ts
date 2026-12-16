import { readFileSync } from "node:fs";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { predict } from "./predict";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PlanStep, PredictionInput, RunStep } from "./types";

/** The steps a player adds first, each under its own name. A maneuver node is the burn Planning hands the prediction for it. */
const STEPS = {
  launch: {
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("km", 10) },
  },
  stage: { kind: "stage", inputs: {} },
  orbit: {
    kind: "reach-orbit",
    inputs: { body: "Kerbin", periapsis: value("km", 80) },
  },
  wait: {
    kind: "wait",
    inputs: { until: "time elapsed", duration: value("s", 60) },
  },
  node: {
    kind: "burn",
    inputs: {
      at: value("s", 900),
      prograde: value("m/s", 20),
      normal: value("m/s", 0),
      radial: value("m/s", 0),
    },
  },
  land: { kind: "land", inputs: { on: "Kerbin" } },
} satisfies Record<string, Omit<PlanStep, "id">>;

type StepName = keyof typeof STEPS;

const nameOf = (plan: readonly StepName[]) => plan.join(", ");

const BETWEEN: readonly StepName[] = ["stage", "orbit", "wait", "node"];

/** A launch, then none, one or two different steps in either order, each with and without a landing last. */
const SHORT: readonly StepName[][] = [
  [],
  ...BETWEEN.map((a) => [a]),
  ...BETWEEN.flatMap((a) => BETWEEN.filter((b) => b !== a).map((b) => [a, b])),
].flatMap((middle): StepName[][] => [
  ["launch", ...middle],
  ["launch", ...middle, "land"],
]);

const LONGER: readonly StepName[][] = [
  ["wait", "launch", "orbit", "land"],
  ["launch", "orbit", "stage", "wait", "node", "land"],
  ["launch", "orbit", "wait", "node", "stage", "land"],
  ["launch", "orbit", "node", "wait", "stage", "land"],
];

const PLANS = [...SHORT, ...LONGER];

/**
 * The plans the prediction is known not to fly to their end, by what it cannot
 * do, each with the steps it leaves. A plan that comes to be flown fails here
 * until its line is taken out.
 */
const NOT_FLOWN: Readonly<
  Record<string, Readonly<Record<string, readonly StepName[]>>>
> = {
  "a maneuver node after a launch with no orbit before it": {
    "launch, node": ["node"],
    "launch, node, land": ["node", "land"],
    "launch, stage, node": ["node"],
    "launch, stage, node, land": ["node", "land"],
    "launch, wait, node": ["node"],
    "launch, wait, node, land": ["node", "land"],
    "launch, node, stage": ["node", "stage"],
    "launch, node, stage, land": ["node", "stage", "land"],
    "launch, node, orbit": ["node", "orbit"],
    "launch, node, orbit, land": ["node", "orbit", "land"],
    "launch, node, wait": ["node", "wait"],
    "launch, node, wait, land": ["node", "wait", "land"],
  },
  "an orbit after a wait that follows the launch": {
    "launch, wait, orbit": ["orbit"],
    "launch, wait, orbit, land": ["orbit", "land"],
  },
};

const KNOWN = new Map(
  Object.values(NOT_FLOWN).flatMap((plans) => Object.entries(plans)),
);

/** The recorded Kerbal X on the pad, which has the Δv and the parachutes for every plan here. */
function kerbalX(plan: readonly StepName[]): PredictionInput {
  const { ut, ...craft } = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/kerbal-x-mun.input.json", import.meta.url),
      "utf8",
    ),
  );
  return {
    ...craft,
    system: stockSystem(ut),
    plan: { steps: plan.map((id) => ({ id, ...STEPS[id] })) },
  };
}

/** What the main run makes of each step of `plan`. */
async function stepsOf(plan: readonly StepName[]): Promise<readonly RunStep[]> {
  const prediction = await predict(kerbalX(plan), {
    paths: keplerPaths,
    batches: 0,
  });
  if (!prediction) throw new Error("cancelled");
  const { steps } = prediction.runs[prediction.centre];
  expect(steps.map((s) => s.stepId)).toEqual(plan);
  return steps;
}

/** The steps of a run it leaves: those its pilot never takes on, and those it never reaches. */
const left = (steps: readonly RunStep[]) =>
  steps
    .filter((s) => !s.covered || s.reachedAt === undefined)
    .map((s) => s.stepId);

describe("the short plans a player makes first", () => {
  it.each(
    PLANS.filter((p) => !KNOWN.has(nameOf(p))).map((p) => [nameOf(p), p]),
  )(
    "flies every step of %s",
    async (_, plan) => {
      const steps = await stepsOf(plan as StepName[]);
      expect(left(steps)).toEqual([]);
      /* A Stage step fires as the step before it ends, so it takes none of the flight. */
      const stage = steps.findIndex((s) => s.stepId === "stage");
      if (stage > 0)
        expect(steps[stage].reachedAt).toBe(steps[stage - 1].reachedAt);
    },
    60_000,
  );

  describe.each(
    Object.entries(NOT_FLOWN),
  )("does not yet fly %s", (_, plans) => {
    it.each(Object.entries(plans))(
      "%s",
      async (name, unflown) => {
        const plan = PLANS.find((p) => nameOf(p) === name);
        if (!plan)
          throw new Error(`${name} is not one of the plans flown here`);
        expect(left(await stepsOf(plan))).toEqual(unflown);
      },
      60_000,
    );
  });
});
