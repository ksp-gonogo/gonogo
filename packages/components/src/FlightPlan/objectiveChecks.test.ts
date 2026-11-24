import { type PlanCondition, value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { type CheckedRun, checkObjectives } from "./objectiveChecks";
import type { PlanObjective } from "./objectives";
import type { PlanStep } from "./plan";

const sample = (
  t: number,
  altitude: number,
): CheckedRun["samples"][number] => ({
  t,
  body: "Kerbin",
  flight: { altitudeAsl: altitude, surfaceSpeed: 0, orbitalSpeed: 0 },
  orbit: { apoapsis: altitude, periapsis: -500_000 },
});

/** A climb to 100 km over 60 s, two steps of the plan reached at 30 s and 60 s. */
const RUN: CheckedRun = {
  samples: [0, 10, 20, 30, 40, 50, 60].map((t) =>
    sample(
      t,
      [0, 20_000, 50_000, 72_000, 85_000, 95_000, 100_000][t / 10] ?? 0,
    ),
  ),
  track: [],
  outcome: { kind: "flying", t: 60 },
  steps: [
    { stepId: "a", covered: true, reachedAt: 30 },
    { stepId: "b", covered: true, reachedAt: 60 },
  ],
};

const plain: PlanStep[] = [
  { id: "a", kind: "launch", inputs: {} },
  { id: "b", kind: "reach-orbit", inputs: {} },
];

/** The same plan with step b added for the objective of that key. */
const addedFor = (key: string): PlanStep[] => [
  plain[0] as PlanStep,
  { ...(plain[1] as PlanStep), objective: key },
];

const above = (m: number): PlanCondition => ({
  kind: "value",
  quantity: "altitude",
  op: ">=",
  value: value("m", m),
});

const objective = (
  key: string,
  condition: PlanCondition | undefined,
): PlanObjective => ({
  key,
  title: `Objective ${key}`,
  group: "A contract",
  source: {
    kind: "contract",
    contract: { id: "c", title: "A contract", parameters: [] },
    objective: { title: `Objective ${key}`, children: [] },
  },
  state: "incomplete",
  mark: "pending",
  optional: false,
  mapping: condition ? { condition } : undefined,
});

describe("the contract objectives a plan's steps were added for", () => {
  it("shows the time the run meets an objective on the step added for it", () => {
    const checks = checkObjectives(
      [objective("x", above(70_000))],
      addedFor("x"),
      RUN,
    );
    expect(checks.rows.get("b")).toEqual({
      key: "x",
      title: "Objective x",
      optional: false,
      mark: "pending",
      result: { kind: "met", at: value("s", 30) },
    });
    expect(checks.rows.get("a")).toBeUndefined();
  });

  it("shows an objective the run never meets as missed, on the step added for it", () => {
    const checks = checkObjectives(
      [objective("y", above(150_000))],
      addedFor("y"),
      RUN,
    );
    expect(checks.rows.get("b")?.result).toEqual({ kind: "missed" });
  });

  it("gives a missed floor the most the run reached and the floor it needed", () => {
    const checks = checkObjectives(
      [objective("y", above(150_000))],
      addedFor("y"),
      RUN,
    );
    expect(checks.rows.get("b")?.shortfall).toEqual({
      quantity: "altitude",
      reached: value("m", 100_000),
      needs: value("m", 150_000),
    });
  });

  it("gives a landing the touchdown speed and the craft's limit it is judged against", () => {
    const landed: CheckedRun = {
      ...RUN,
      outcome: {
        kind: "impact",
        t: 60,
        latitude: 0,
        longitude: 0,
        speed: 14,
        touchdownLimit: 12,
        body: "Kerbin",
      },
    };
    const checks = checkObjectives(
      [{ ...objective("z", { kind: "landed" }) }],
      addedFor("z"),
      landed,
    );
    const row = checks.rows.get("b");
    expect(row?.touchdown).toEqual(value("m/s", 14));
    expect(row?.touchdownLimit).toEqual(value("m/s", 12));
  });

  it("puts an objective on no step the operator did not add it to", () => {
    const checks = checkObjectives(
      [
        objective("x", above(70_000)),
        objective("y", above(150_000)),
        { ...objective("c", above(1)), state: "complete" },
        { ...objective("f", above(1)), state: "failed" },
      ],
      plain,
      RUN,
    );
    expect(checks.rows.size).toBe(0);
  });

  it("gives a step the one objective it was added for, never a second", () => {
    const checks = checkObjectives(
      [objective("x", above(70_000)), objective("y", above(150_000))],
      addedFor("x"),
      RUN,
    );
    expect(checks.rows.size).toBe(1);
    expect(checks.rows.get("b")?.key).toBe("x");
  });

  it("shows nothing for an objective the prediction cannot judge", () => {
    const checks = checkObjectives(
      [
        objective("speed", {
          kind: "value",
          quantity: "surface speed",
          op: ">=",
          value: value("m/s", 100),
        }),
        objective("none", undefined),
      ],
      [
        { ...(plain[0] as PlanStep), objective: "speed" },
        { ...(plain[1] as PlanStep), objective: "none" },
      ],
      { ...RUN, samples: [], track: [] },
    );
    expect(checks.rows.size).toBe(0);
  });

  it("shows an objective the game already has complete or failed as it has it, on its own step only", () => {
    const done = { ...objective("c", undefined), state: "complete" as const };
    const lost = { ...objective("f", above(1)), state: "failed" as const };
    const checks = checkObjectives(
      [done, lost],
      [
        { ...(plain[0] as PlanStep), objective: "c" },
        { ...(plain[1] as PlanStep), objective: "f" },
      ],
      RUN,
    );
    expect(checks.rows.get("a")?.result.kind).toBe("complete");
    expect(checks.rows.get("b")?.result.kind).toBe("failed");
  });

  it("judges a landing objective by the touchdown speed against what the craft survives", () => {
    const landing = objective("l", { kind: "landed", body: "Kerbin" });
    const touch = (speed: number, limit: number | undefined): CheckedRun => ({
      ...RUN,
      outcome: {
        kind: "impact",
        t: 60,
        latitude: 0,
        longitude: 0,
        speed,
        ...(limit === undefined ? {} : { touchdownLimit: limit }),
      },
    });
    const result = (run: CheckedRun) =>
      checkObjectives([landing], addedFor("l"), run).rows.get("b")?.result;
    expect(result(touch(5, 12))).toEqual({ kind: "met", at: value("s", 60) });
    expect(
      checkObjectives([landing], addedFor("l"), touch(40, 12)).rows.get("b")
        ?.touchdown,
    ).toEqual(value("m/s", 40));
    expect(result(touch(40, 12))).toEqual({ kind: "missed" });
    expect(result(touch(5, undefined))).toBeUndefined();
  });

  it("says nothing without a run", () => {
    expect(
      checkObjectives([objective("x", above(1))], addedFor("x"), undefined),
    ).toEqual({ rows: new Map() });
  });
});
