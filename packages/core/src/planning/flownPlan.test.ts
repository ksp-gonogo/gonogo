import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { flownPlan } from "./flightAdapter";

const burn = (id: string, inputs: Record<string, unknown>) =>
  ({
    id,
    kind: "burn",
    inputs: {
      prograde: value("m/s", 10),
      normal: value("m/s", 0),
      radial: value("m/s", 0),
      ...inputs,
    },
  }) as Parameters<typeof flownPlan>[0][number];

const flown = (steps: Parameters<typeof flownPlan>[0]) =>
  flownPlan(steps, new Map(), [], 5_000, -1_000);

describe("flownPlan", () => {
  it("flies a burn anchored to a point of the orbit in its place in the plan, with no time of its own", () => {
    const plan = flown([
      /* The time it holds has passed, and does not stop it being flown. */
      burn("anchored", { moment: "apoapsis", at: value("s", 600) }),
      burn("later", { at: value("s", 9_000) }),
    ]);

    expect(plan.map((s) => s.id)).toEqual(["anchored", "later"]);
    expect(plan[0].inputs.at).toBeUndefined();
    expect(plan[0].inputs.moment).toBe("apoapsis");
  });

  it("still orders burns timed by the clock by their times, and drops one whose time has passed", () => {
    const plan = flown([
      burn("second", { at: value("s", 9_000) }),
      burn("first", { at: value("s", 3_000) }),
      burn("gone", { at: value("s", 600) }),
    ]);

    expect(plan.map((s) => s.id)).toEqual(["first", "second"]);
  });
});
