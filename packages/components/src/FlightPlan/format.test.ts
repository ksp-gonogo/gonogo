import { type PlanStepValue, value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import "./coreSteps";
import {
  controlLossLabel,
  forecastDvDetail,
  likelyToFailTip,
  needsAnyDv,
  planningBadge,
  planVerdict,
  progressToward,
  runCutTip,
  stepBadge,
  stepName,
  stepTarget,
  unknownReason,
} from "./format";
import { MANEUVER } from "./plan";
import { asFlown } from "./section";

describe("the caution for a prediction whose runs lose control", () => {
  it("names the moment the first run loses control and the share that do", () => {
    expect(controlLossLabel({ at: 17.86, runs: 96, of: 96 })).toMatch(
      /^Loses control at T\+18s in 100% of simulated runs$/,
    );
    expect(controlLossLabel({ at: 17.86, runs: 2, of: 96 })).toMatch(
      /^Loses control at T\+18s in 2% of simulated runs$/,
    );
  });
});

describe("a met step's badge", () => {
  it("carries no figure when every simulated run met it", () => {
    expect(
      stepBadge({ kind: "met" } as never, { met: 96, of: 96 })?.figure,
    ).toBeUndefined();
  });

  it("carries the share when some did not", () => {
    expect(
      stepBadge({ kind: "met" } as never, { met: 88, of: 96 })?.figure,
    ).toMatch(/^92%$/);
  });
});

describe("a likely-to-fail step's badge", () => {
  it("carries no figure when no simulated run met it", () => {
    expect(
      stepBadge({ kind: "likely-to-fail", met: 0, of: 96 } as never)?.figure,
    ).toBeUndefined();
  });

  it("carries the share of simulated runs that met it when some did", () => {
    expect(
      stepBadge({ kind: "likely-to-fail", met: 24, of: 96 } as never)?.figure,
    ).toMatch(/^25%$/);
  });
});

describe("the verdict once a step has failed in flight", () => {
  const failed = { kind: "failed-at", step: 1 } as const;
  const said = { label: "Failed at step 1", tone: "nogo" } as const;

  it("is that failure, whatever a prediction expects of the rest", () => {
    expect(planVerdict(failed, undefined)).toEqual(said);
    expect(planVerdict(failed, { runs: 96, of: 96 })).toEqual(said);
    expect(planVerdict(failed, undefined, "No prediction")).toEqual(said);
    expect(planVerdict(failed, undefined, false, true)).toEqual(said);
    expect(planVerdict(failed, undefined, false, false, true)).toEqual(said);
  });

  it("stays on show while a prediction is under way", () => {
    expect(planningBadge(said, true, "Simulating", "Simulating", true)).toEqual(
      { badge: said, beside: "Simulating" },
    );
  });
});

describe("a step a cut run never got to", () => {
  const status = { kind: "run-cut", met: 0, of: 1, cut: 1 } as const;

  it("says the run was cut, as a caution rather than a failure", () => {
    expect(stepBadge(status)).toMatchObject({
      label: "Run cut",
      tone: "caution",
    });
    expect(planVerdict({ kind: "run-cut" }, undefined).label).toBe("Run cut");
  });

  it("is the plan's verdict for a cut main run, unless a step already fails", () => {
    expect(
      planVerdict({ kind: "on-plan" }, undefined, false, false, true).label,
    ).toBe("Run cut");
    expect(
      planVerdict({ kind: "fails-at", step: 2 }, undefined, false, false, true)
        .tone,
    ).toBe("nogo");
  });

  it("says why, counting the runs where there are several", () => {
    expect(runCutTip(status)).toBe(
      "Main run was cut at the time limit before this step was met",
    );
    expect(runCutTip({ met: 12, of: 96, cut: 60, drawn: true })).toBe(
      "Met in 12 of 96 drawn runs, 60 cut at the time limit before meeting it",
    );
  });

  it("names a cut run's end in a likely-to-fail step's tip", () => {
    expect(
      likelyToFailTip(
        { met: 0, of: 1 },
        { outcome: { kind: "flying", t: 200, timeCapped: true } },
        0,
      ),
    ).toBe("Not met in the main run, which was cut at the time limit");
  });
});

describe("the plan's verdict", () => {
  it("is the loss of control when the prediction has one, outranking a Δv margin", () => {
    expect(planVerdict({ kind: "on-plan" }, { runs: 96, of: 96 })).toEqual({
      label: "Control loss",
      tone: "nogo",
    });
    expect(planVerdict({ kind: "on-plan" }, { runs: 12, of: 96 }).tone).toBe(
      "caution",
    );
  });

  it("is the plan's state without one", () => {
    expect(planVerdict({ kind: "on-plan" }, undefined).label).toBe("On plan");
  });
});

describe("whether a plan's Δv figures say anything", () => {
  it("is false for a plan whose steps need no Δv, such as a launch alone", () => {
    expect(needsAnyDv([{ step: { needsDv: undefined } as never }])).toBe(false);
    expect(
      needsAnyDv([{ step: { needsDv: value("m/s", 3_400) } as never }]),
    ).toBe(true);
  });
});

describe("a step's name", () => {
  it("names a manoeuvre node's burn by what it does", () => {
    expect(
      stepName({
        id: "burn-n1-0",
        kind: "burn",
        inputs: {
          at: value("s", 60),
          prograde: value("m/s", 100),
          normal: value("m/s", 0),
          radial: value("m/s", 0),
        },
      }),
    ).toBe("Fixed Δv burn");
  });
});

describe("a step as the prediction flies it", () => {
  it("flies a Maneuver step as a burn of its time and Δv, naming its node once one is placed", () => {
    const step = {
      id: "maneuver-3",
      kind: MANEUVER,
      inputs: {
        at: value("s", 900),
        prograde: value("m/s", 300),
        node: "node-7",
      },
    };
    expect(asFlown(step)).toEqual({
      ...step,
      kind: "burn",
      inputs: {
        at: value("s", 900),
        prograde: value("m/s", 300),
        normal: value("m/s", 0),
        radial: value("m/s", 0),
        node: "node-7",
      },
    });
    const unplaced = {
      ...step,
      inputs: { at: value("s", 900), prograde: value("m/s", 300) },
    };
    expect(asFlown(unplaced).inputs).not.toHaveProperty("node");
    const launch = { id: "s0", kind: "launch", inputs: {} };
    expect(asFlown(launch)).toBe(launch);
  });

  it("names a Maneuver step by its kind and shows its Δv beside it", () => {
    const step = {
      id: "maneuver-3",
      kind: MANEUVER,
      inputs: {
        at: value("s", 900),
        prograde: value("m/s", 300),
        normal: value("m/s", 0),
        radial: value("m/s", 400),
      },
    };
    expect(stepName(step)).toBe("Maneuver");
    expect(stepTarget(step)).toMatch(/^500\sm\/s$/);
  });
});

describe("the heading's Δv figure before a flight", () => {
  const step = (left?: number) => ({
    runs: left === undefined ? {} : { dvLeft: { median: left } },
  });

  it("names the Δv the runs had left after the last step any run reached", () => {
    expect(forecastDvDetail([step(3_000), step(315)])).toMatch(
      /^Δv left 315\s*m\/s$/,
    );
  });

  it("names the step when the runs never reached the plan's last", () => {
    expect(forecastDvDetail([step(2_992), step()])).toMatch(
      /^Δv left 2992\s*m\/s after step 1$/,
    );
  });

  it("shows no figure when no run reached a step, rather than zero", () => {
    expect(forecastDvDetail([step(), step()])).toBeUndefined();
  });

  it("never reads a negative Δv left", () => {
    expect(forecastDvDetail([step(-4)])).toMatch(/^Δv left 0\s*m\/s$/);
  });
});

describe("the card of a step that settles the propellant", () => {
  const step = (inputs: Record<string, PlanStepValue>) => ({
    id: "s",
    kind: "settle-propellant",
    inputs,
    intents: [],
  });

  it("draws the source and the time, with its unit, beside the name", () => {
    expect(
      stepTarget(step({ source: "RCS", duration: value("s", 5) })),
    ).toMatch(/^RCS, 5\s?s$/);
    expect(
      stepTarget(step({ source: "Sepratron I", duration: value("s", 2) })),
    ).toMatch(/^Sepratron I, 2\s?s$/);
  });

  it("draws the time the source burns in place of the time given, when the prediction says", () => {
    expect(
      stepTarget(
        step({ source: "Sepratron I", duration: value("s", 5), count: 2 }),
        8,
      ),
    ).toMatch(/^2 × Sepratron I, 8\s?s$/);
  });

  it("draws nothing for a step with no source or no time", () => {
    expect(stepTarget(step({ source: "RCS" }))).toBeUndefined();
  });
});

describe("the line a step gives for having no verdict", () => {
  it("names each resource the prediction does not know once, however many stores hold it", () => {
    expect(
      unknownReason([
        { resource: "ElectricCharge", name: "Electric Charge" },
        { resource: "subject.Kerbin.Surface", name: "Temperature Scan data" },
        { resource: "subject.Mun.Surface", name: "Temperature Scan data" },
        { resource: "subject.Minmus.Surface", name: "Temperature Scan data" },
        { resource: "Ore" },
      ]),
    ).toEqual({
      line: "Electric Charge, Temperature Scan data, Ore not known",
      more: [],
    });
  });

  it("names the first few and counts the rest, however many are not known", () => {
    const many = Array.from({ length: 417 }, (_, i) => ({
      resource: `r${i}`,
      name: `Rule ${i}`,
    }));
    const { line, more } = unknownReason([...many, ...many]);
    expect(line).toBe("Rule 0, Rule 1, Rule 2 and 414 more not known");
    expect(more).toHaveLength(414);
    expect(new Set(more).size).toBe(414);
  });
});

describe("a Launch step's target", () => {
  const launch = (heading: number, km: number) => ({
    id: "l",
    kind: "launch",
    inputs: { heading: value("°", heading), clearAltitude: value("km", km) },
  });

  it("names its heading and the altitude it is met at, and follows both", () => {
    expect(stepTarget(launch(90, 10))).toMatch(/^90\s?° to 10\s?km$/);
    expect(stepTarget(launch(45, 12.5))).toMatch(/^45\s?° to 12\.5\s?km$/);
  });

  it("names the altitude the pilot clears where the step names none", () => {
    const saved = {
      id: "l",
      kind: "launch",
      inputs: { heading: value("°", 90) },
    };
    expect(stepTarget(saved)).toMatch(/^90\s?° to 10\s?km$/);
  });
});

describe("how far a run got toward a Launch step's altitude", () => {
  const launch = {
    id: "l",
    kind: "launch",
    inputs: { heading: value("°", 90), clearAltitude: value("km", 10) },
  };

  it("gives the height the run reached against the height asked for", () => {
    expect(progressToward(launch, 1_700, false)).toMatch(
      /^Reached 1\.7\s?km of 10\s?km$/,
    );
  });

  it("names the run where the prediction has several", () => {
    expect(progressToward(launch, 1_700, true)).toMatch(
      /^Main run reached 1\.7\s?km of 10\s?km$/,
    );
  });

  it("measures a step that names no altitude against the one the pilot clears", () => {
    const saved = {
      id: "l",
      kind: "launch",
      inputs: { heading: value("°", 90) },
    };
    expect(progressToward(saved, 110, false)).toMatch(
      /^Reached 110(\.0)?\s?m of 10\s?km$/,
    );
  });

  it("says nothing for a run that got there, no run, or a step with no altitude", () => {
    expect(progressToward(launch, 10_500, false)).toBeUndefined();
    expect(progressToward(launch, undefined, false)).toBeUndefined();
    expect(
      progressToward({ id: "w", kind: "wait", inputs: {} }, 100, false),
    ).toBeUndefined();
  });
});

describe("the tip of a Launch step with a target", () => {
  const status = { met: 0, of: 96, drawn: true as const };

  it("says nothing of a run other than the main run", () => {
    expect(
      likelyToFailTip(
        status,
        {
          outcome: {
            kind: "impact",
            t: 40,
            latitude: 0,
            longitude: 0,
            speed: 11,
          },
        },
        23,
        "Main run reached 1.7 km of 10 km",
      ),
    ).toBe("Main run reached 1.7 km of 10 km");
  });
});
