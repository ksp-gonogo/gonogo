import {
  liveRunNow,
  type RelayedRun,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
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

  it("carries how far each parachute opens, the hottest moment and the speeds safe to open at to the other screen", () => {
    const given: RelayedRun = {
      generation: 1,
      startUt: 5,
      endUt: 95,
      endReason: "x",
      gaps: [],
      terminal: true,
      columns: {
        t: [0, 90],
        body: [1, 1],
        altitudeAsl: [60_000, 0],
        orbitalSpeed: [2_200, 180],
        sma: [400_000, 400_000],
        ecc: [0.6, 0.6],
        inc: [0, 0],
        lan: [0, 0],
        argPe: [0, 0],
        meanAnomalyAtEpoch: [0, 0],
        mu: [3.5316e12, 3.5316e12],
      },
      events: [
        { kind: "parachute", ut: 60, opening: "semi-deployed" },
        { kind: "parachute", ut: 80, opening: "deployed" },
      ],
      peakHeat: {
        ut: 30,
        partId: "7",
        title: "Heat Shield",
        temperature: 1_650,
        share: 0.5,
      },
      chuteSafe: [
        { altitude: 0, speed: 450 },
        { altitude: 10_000, speed: 520 },
      ],
      regime: { depth: 70_000, throttle: 0, resting: false },
      steps: {},
    };
    const held = runFromRelay(JSON.parse(JSON.stringify(given)));
    expect(held.events).toEqual(given.events);
    expect(held.peakHeat).toEqual(given.peakHeat);
    expect(held.chuteSafe).toEqual(given.chuteSafe);
  });
});
