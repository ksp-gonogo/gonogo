import { liveRunNow, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { describe, expect, it } from "vitest";
import { runFromRelay } from "./relay";

describe("the live run relayed to a screen that holds none of its own", () => {
  it("keeps a run that could not be flown not known on the other screen", () => {
    setLiveRun(
      runFromRelay({
        generation: 1,
        startUt: 5,
        endUt: 5,
        endReason: "x",
        gaps: [],
        terminal: true,
        notKnown: "a fly-by-wire override is steering the craft",
        columns: {
          t: [],
          body: [],
          altitudeAsl: [],
          orbitalSpeed: [],
          sma: [],
          ecc: [],
          inc: [],
          lan: [],
          argPe: [],
          meanAnomalyAtEpoch: [],
          mu: [],
        },
        regime: { depth: 0, throttle: 0, resting: false },
        steps: {},
      }),
    );
    expect(liveRunNow()?.notKnown).toBe(
      "a fly-by-wire override is steering the craft",
    );
    expect(liveRunNow()?.stateAt(5)).toBeUndefined();
    setLiveRun(undefined);
  });
});
