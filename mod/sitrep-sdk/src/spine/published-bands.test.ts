import { afterEach, describe, expect, it } from "vitest";
import { Quality, Staleness } from "../__generated__/contract";
import { registerPredictionModel } from "../api/prediction-models";
import { setLiveRun } from "./live-run";
import { registerLiveRunReckoners } from "./live-run-reckoners";
import { type RelayedRun, runFromRelay } from "./live-run-relay";
import { getReckoner } from "./reckoners";

const flat = (v: number) => [v, v];

/** A run of 100 s whose one store falls from 50 to 0, with a measured miss of 3 units at 40 s of lead for the published field. */
function relayed(steps: RelayedRun["steps"]): RelayedRun {
  return {
    generation: 1,
    startUt: 1000,
    endUt: 1100,
    endReason: "test",
    gaps: [],
    terminal: false,
    delay: { notKnown: "" },
    columns: {
      t: [0, 100],
      body: flat(1),
      altitudeAsl: flat(100_000),
      orbitalSpeed: flat(2_200),
      sma: flat(700_000),
      ecc: flat(0),
      inc: flat(0),
      lan: flat(0),
      argPe: flat(0),
      meanAnomalyAtEpoch: flat(0),
      mu: flat(3.5316e12),
    },
    stores: { t: [0, 100], names: ["science"], amounts: [[50, 0]] },
    events: [],
    regime: { depth: 0, throttle: 0, resting: false },
    steps,
  };
}

const reckonAt = (ut: number) => {
  const elected = getReckoner("science.lab");
  if (!elected) throw new Error("no model elected");
  const point = {
    validAt: 1000,
    payload: [{ partId: "lab", storedScience: 50 }],
    meta: {
      source: "vessel:probe",
      validAt: 1000,
      seq: 0,
      deliveredAt: 1000,
      vantage: "ground:ksc",
      quality: Quality.OnRails,
      active: true,
      staleness: Staleness.Fresh,
      timelineEpoch: 0,
    },
    epoch: 0,
  };
  const answer = elected.definition.reckon(point, [], {
    grade: undefined,
    reckonUt: ut,
    viewUt: 1000,
    history: [point],
  });
  if ("declined" in answer) throw new Error("the model declined");
  return answer;
};

afterEach(() => setLiveRun(undefined));

describe("a published field's band", () => {
  registerPredictionModel({
    id: "test.bands",
    deps: [],
    build: () => null,
    publishes: [
      {
        topic: "science.lab",
        field: "storedScience",
        entryKey: "partId",
        store: "science",
        unit: "science",
      },
    ],
  });
  registerLiveRunReckoners();

  it("is the miss measured for that field, either side of the run's amount", () => {
    setLiveRun(
      runFromRelay(
        relayed({
          "coast\0published:science.lab:storedScience": [
            { lead: 40, residual: 3 },
          ],
        }),
      ),
    );
    const answer = reckonAt(1050);
    const band = answer.bandAt?.(1050)?.["0.storedScience"];
    expect(band?.kind).toBe("measured");
    expect(band?.lo.magnitude).toBeCloseTo(22);
    expect(band?.value.magnitude).toBeCloseTo(25);
    expect(band?.hi.magnitude).toBeCloseTo(28);
  });

  it("is absent for a lead nearer than anything measured, never zero", () => {
    setLiveRun(
      runFromRelay(
        relayed({
          "coast\0published:science.lab:storedScience": [
            { lead: 40, residual: 3 },
          ],
        }),
      ),
    );
    expect(reckonAt(1020).bandAt?.(1020)).toBeUndefined();
  });

  it("is absent when nothing was measured of the field", () => {
    setLiveRun(runFromRelay(relayed({})));
    expect(reckonAt(1050).bandAt?.(1050)).toBeUndefined();
  });
});
