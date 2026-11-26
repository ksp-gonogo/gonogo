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
  it("reads on the card as its group, label and when", () => {
    expect(stepTarget(step({ group: 2, label: "Fairing", when: "none" }))).toBe(
      "AG2 \u00b7 Fairing",
    );
    expect(
      stepTarget(
        step({
          group: 2,
          label: "Fairing",
          when: "time",
          after: value("s", 330),
        }),
      ),
    ).toMatch(/^AG2 \u00b7 Fairing \u00b7 T\+5\s?min 30\s?s$/);
    expect(
      stepTarget(
        step({
          group: 2,
          label: "Fairing",
          when: "threshold",
          reading: "vessel.flight.altitudeAsl",
          op: ">=",
          limit: value("m", 55_000),
          vantage: "command",
        }),
      ),
    ).toMatch(/Altitude \(sea level\) >= 55(\.0)?\s?km \(received\)$/);
  });

  it("reads its time as not known, never as T+0, when it is set to fire at a time that cannot be read", () => {
    for (const after of [undefined, "soon"]) {
      const unread = step({
        group: 3,
        label: "Fairing",
        when: "time",
        ...(after === undefined ? {} : { after }),
      });
      expect(stepTarget(unread)).toBe("AG3 \u00b7 Fairing \u00b7 T+\u2014");
      expect(stepTargetHint(unread)).toBe("Time not known");
    }
    expect(
      stepTargetHint(step({ group: 3, when: "time", after: value("s", 50) })),
    ).toBeUndefined();
  });

  it("is not known to have fired with no when, since no alarm is armed for it", () => {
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

  it("is reached at its time, at its reading, or when its group is seen fired", () => {
    expect(
      stepReached(
        step({ group: 2, when: "time", after: value("s", 300) }),
        live(),
      ),
    ).toBe(false);
    expect(
      stepReached(
        step({ group: 2, when: "time", after: value("s", 60) }),
        live(),
      ),
    ).toBe(true);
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

  it("set to fire on what is received, is not reached by its condition holding, only by its group's change being heard", () => {
    const received = step({
      group: 2,
      when: "threshold",
      reading: "vessel.flight.altitudeAsl",
      op: ">=",
      limit: 55_000,
      vantage: "command",
    });
    expect(stepReached(received, live())).toBe(false);
    expect(
      stepReached(received, live({ firedAt: new Map([[2, value("s", 90)]]) })),
    ).toBe(true);
  });
  it("is not reached at lift-off when set to fire at a time that has no time", () => {
    expect(
      stepReached(
        step({ group: 2, when: "time" }),
        live({ missionTime: value("s", 0) }),
      ),
    ).toBe(false);
  });
});
