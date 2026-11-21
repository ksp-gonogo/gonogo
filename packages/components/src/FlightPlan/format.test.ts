import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import "./coreSteps";
import {
  controlLossLabel,
  needsAnyDv,
  planVerdict,
  stepBadge,
  stepName,
  stepTarget,
} from "./format";
import { MANEUVER } from "./plan";
import { asFlown } from "./section";

describe("the caution for a prediction whose runs lose control", () => {
  it("names the moment the first run loses control and the share that do", () => {
    expect(controlLossLabel({ at: 17.86, runs: 96, of: 96 })).toMatch(
      /^Loses control at T\+18s in 100\s% of simulated runs$/,
    );
    expect(controlLossLabel({ at: 17.86, runs: 2, of: 96 })).toMatch(
      /^Loses control at T\+18s in 2\s% of simulated runs$/,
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
    ).toMatch(/^92\s%$/);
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
    ).toMatch(/^25\s%$/);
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
        intents: [],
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
      intents: [],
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
    const launch = { id: "s0", kind: "launch", inputs: {}, intents: [] };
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
      intents: [],
    };
    expect(stepName(step)).toBe("Maneuver");
    expect(stepTarget(step)).toMatch(/^500\sm\/s$/);
  });
});
