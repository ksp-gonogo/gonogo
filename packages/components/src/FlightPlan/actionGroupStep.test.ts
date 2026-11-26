import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { stepTarget, stepTargetHint } from "./format";
import type { PlanStep } from "./plan";
import { type PlanLive, stepReached } from "./scoring";

const step = (inputs: PlanStep["inputs"]): PlanStep => ({
  id: "g",
  kind: "action-group",
  inputs,
});

const live = (over: Partial<PlanLive> = {}): PlanLive => ({
  missionTime: value("s", 100),
  altitude: value("m", 60_000),
  apoapsis: undefined,
  periapsis: undefined,
  atmosphereTop: undefined,
  body: "Kerbin",
  landed: false,
  dvLeft: undefined,
  dvVacuum: undefined,
  firedAt: new Map(),
  ...over,
});

describe("an Action group step", () => {
  it("reads on the card as its group, label and what it waits for", () => {
    expect(stepTarget(step({ group: 2, label: "Fairing", when: "none" }))).toBe(
      "AG2 \u00b7 Fairing",
    );
    expect(
      stepTarget(
        step({
          group: 2,
          label: "Fairing",
          when: "threshold",
          reading: "vessel.flight.altitudeAsl",
          op: ">=",
          limit: value("m", 55_000),
        }),
      ),
    ).toMatch(
      /^AG2 \u00b7 Fairing \u00b7 Altitude \(sea level\) >= 55(\.0)?\s?km$/,
    );
  });

  it("reads a step saved to fire at a time after lift-off as waiting for nothing more, with no hint", () => {
    const saved = step({ group: 3, label: "Fairing", when: "time" });
    expect(stepTarget(saved)).toBe("AG3 \u00b7 Fairing");
    expect(stepTargetHint(saved)).toBeUndefined();
  });

  it("is not known to have fired with nothing to wait for until its group is seen fired", () => {
    expect(
      stepReached(step({ group: 2, when: "none" }), live()),
    ).toBeUndefined();
    expect(
      stepReached(
        step({ group: 2, when: "none" }),
        live({ firedAt: new Map([[2, value("s", 90)]]) }),
      ),
    ).toBe(true);
  });

  it("is reached at its reading, or when its group is seen fired", () => {
    const high = step({
      group: 2,
      when: "threshold",
      reading: "vessel.flight.altitudeAsl",
      op: ">=",
      limit: value("m", 55_000),
    });
    expect(stepReached(high, live())).toBe(true);
    expect(stepReached(high, live({ altitude: value("m", 10_000) }))).toBe(
      false,
    );
    expect(
      stepReached(
        high,
        live({
          altitude: value("m", 10_000),
          firedAt: new Map([[2, value("s", 50)]]),
        }),
      ),
    ).toBe(true);
  });
});
