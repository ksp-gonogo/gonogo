import { value } from "@ksp-gonogo/sitrep-sdk";
import { renderHook } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import {
  figureAfterEdit,
  withFlownCosts,
  withFlownCostsInFlight,
} from "./flownCost";
import type { PlanStep } from "./plan";
import { resetPlanStoreCache, savePlan, useFlightPlans } from "./planStore";
import type { PredictedStep } from "./scoring";
import { asFlown } from "./section";

const launch: PlanStep = { id: "go", kind: "launch", inputs: {} };
const orbit: PlanStep = {
  id: "orbit",
  kind: "reach-orbit",
  inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
};
const manual: PlanStep = {
  id: "hand",
  kind: "manual",
  inputs: {},
  needsDv: value("m/s", 40),
};

/** A step's verdict from three runs, `met` of which got to it having used `used` m/s. */
const runs = (met: number, used?: number): PredictedStep => ({
  met,
  of: 3,
  ...(used === undefined
    ? {}
    : { dvUsed: { median: used, min: used, max: used } }),
});

const figures = (steps: readonly PlanStep[] | undefined) =>
  steps?.map((s) => s.needsDv?.in("m/s").valueOf());

describe("withFlownCosts", () => {
  it("puts on each flown step the Δv the runs that met it used", () => {
    const next = withFlownCosts(
      [launch, orbit, manual],
      new Map([
        ["go", runs(3, 900)],
        ["orbit", runs(3, 2_300)],
        ["hand", runs(3, 7)],
      ]),
    );
    expect(figures(next)).toEqual([900, 2_300, 40]);
  });

  it("takes away a figure the runs never got to again", () => {
    const next = withFlownCosts(
      [{ ...orbit, needsDv: value("m/s", 2_300) }],
      new Map([["orbit", runs(0)]]),
    );
    expect(figures(next)).toEqual([undefined]);
  });

  it.each([
    [
      "a figure within 1 m/s of the one held",
      new Map([["orbit", runs(3, 2_300.4)]]),
    ],
    ["a step the runs say nothing of", new Map<string, PredictedStep>()],
    ["no run yet flown", new Map([["orbit", { met: 0, of: 0 }]])],
  ])("changes nothing for %s", (_, flown) => {
    expect(
      withFlownCosts(
        [{ ...orbit, needsDv: value("m/s", 2_300), flown: true }],
        flown,
      ),
    ).toBeUndefined();
  });
});

describe("figureAfterEdit", () => {
  const held = { ...orbit, needsDv: value("m/s", 2_300) };

  it("keeps a measured figure while the step asks for the same thing", () => {
    expect(
      figureAfterEdit(held, { ...held.inputs })
        ?.in("m/s")
        .valueOf(),
    ).toBe(2_300);
  });

  it("drops it once the step asks for something else", () => {
    expect(
      figureAfterEdit(held, {
        body: "Kerbin",
        periapsis: value("m", 200_000),
      }),
    ).toBeUndefined();
  });

  it("leaves a figure no run measured as it was", () => {
    expect(figureAfterEdit(manual, { note: "x" })?.in("m/s").valueOf()).toBe(
      40,
    );
  });
});

describe("asFlown", () => {
  it("leaves the measured Δv off, so writing it back does not ask for another run", () => {
    expect(asFlown({ ...orbit, needsDv: value("m/s", 2_300) })).toEqual(orbit);
  });

  it("hands the prediction the same step before and after a run's figures are written to it", () => {
    const measured = withFlownCosts(
      [orbit],
      new Map([[orbit.id, runs(3, 2_300)]]),
    );
    expect(measured?.[0].flown).toBe(true);
    expect(measured?.map(asFlown)).toEqual([asFlown(orbit)]);
  });
});

describe("a stored plan", () => {
  const read = (step: PlanStep) => {
    resetPlanStoreCache();
    savePlan({ id: "p", name: "P", reserve: 0.1, steps: [step] });
    resetPlanStoreCache();
    return figures(renderHook(useFlightPlans).result.current[0]?.steps);
  };

  it("drops a figure no run measured from a step only a run can cost", () => {
    expect(read({ ...orbit, needsDv: value("m/s", 3_400) })).toEqual([
      undefined,
    ]);
  });

  it("keeps the figure a run measured", () => {
    const [measured] = withFlownCosts(
      [orbit],
      new Map([["orbit", runs(3, 2_300)]]),
    ) ?? [orbit];
    expect(read(measured)).toEqual([2_300]);
  });

  it("keeps a figure typed on a step by hand", () => {
    expect(read(manual)).toEqual([40]);
  });
});

describe("withFlownCostsInFlight", () => {
  const transfer: PlanStep = {
    id: "mun",
    kind: "transfer",
    inputs: { to: "Mun" },
  };
  const held = (step: PlanStep, dv: number): PlanStep => ({
    ...step,
    needsDv: value("m/s", dv),
    flown: true,
  });
  const measured = new Map([
    ["orbit", runs(3, 700)],
    ["mun", runs(3, 850)],
  ]);

  it("gives a step not yet begun what the runs used on it", () => {
    const next = withFlownCostsInFlight(
      [held(launch, 900), held(orbit, 2_300), transfer],
      measured,
      { from: 1 },
    );
    expect(figures(next)).toEqual([900, 2_300, 850]);
  });

  it("leaves the figure of the step being flown, which the runs measure only the rest of", () => {
    expect(
      withFlownCostsInFlight(
        [held(launch, 900), held(orbit, 2_300)],
        measured,
        { from: 1, spent: value("m/s", 2_500) },
      ),
    ).toBeUndefined();
  });

  it("gives the step being flown what is left to use where the pad's Δv is not known", () => {
    const next = withFlownCostsInFlight([transfer], measured, { from: 0 });
    expect(figures(next)).toEqual([850]);
  });

  it("counts on the step being flown the Δv already spent beyond the steps before it", () => {
    const next = withFlownCostsInFlight(
      [held(launch, 900), held(orbit, 2_300), transfer],
      measured,
      { from: 2, spent: value("m/s", 3_300) },
    );
    expect(figures(next)).toEqual([900, 2_300, 950]);
  });

  it("counts nothing extra where the steps before it took less than their figures", () => {
    const next = withFlownCostsInFlight(
      [held(launch, 900), held(orbit, 2_300), transfer],
      measured,
      { from: 2, spent: value("m/s", 3_000) },
    );
    expect(figures(next)).toEqual([900, 2_300, 850]);
  });

  it("keeps the figure of a step no run got to", () => {
    expect(
      withFlownCostsInFlight(
        [held(orbit, 2_300), held(transfer, 850)],
        new Map([["mun", runs(0)]]),
        { from: 0 },
      ),
    ).toBeUndefined();
  });

  it("leaves a step flown as burns of its own, whose runs are of its last burn alone", () => {
    expect(
      withFlownCostsInFlight([orbit], measured, {
        from: 0,
        burns: new Set(["orbit"]),
      }),
    ).toBeUndefined();
  });

  it("leaves a transfer already part flown, whose spent Δv is counted on the step", () => {
    expect(
      withFlownCostsInFlight(
        [{ ...transfer, inputs: { to: "Mun", dvFlown: value("m/s", 200) } }],
        measured,
        { from: 0 },
      ),
    ).toBeUndefined();
  });
});
