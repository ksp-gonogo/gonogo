import type {
  PredictedSample,
  PredictionRun,
  StageMark,
} from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import { summariseLanding } from "./planningLanding";

/** A moment of a flight over Kerbin at a height and a speed, with nothing else about it of note. */
const sample = (
  t: number,
  altitudeAsl: number,
  surfaceSpeed = 50,
): PredictedSample => ({
  t,
  body: "Kerbin",
  state: { position: [600_000 + altitudeAsl, 0, 0], velocity: [0, 0, 0] },
  flight: {
    latitude: 0,
    longitude: 0,
    altitudeAsl,
    verticalSpeed: 0,
    surfaceSpeed,
    orbitalSpeed: surfaceSpeed,
    gForce: 1,
    dynamicPressureKPa: 0,
    mach: 0,
    atmDensity: 0,
  },
  orbit: {
    sma: 300_000,
    ecc: 0.99,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    apoapsis: altitudeAsl,
    periapsis: -590_000,
    mu: 3.5316e12,
  },
  propulsion: {
    totalMass: 1,
    dryMass: 1,
    currentThrust: 0,
    availableThrust: 0,
    massFlow: 0,
  },
  control: { throttle: 0, pitch: 0, yaw: 0, roll: 0 },
  attitude: { heading: 90, pitch: 90, roll: 0, angleOfAttack: 0 },
  structure: { currentStage: 0, partCount: 1 },
  resources: {},
  tanks: {},
  dv: {
    stages: [],
    summary: { stageCount: 0, totalDvVac: 0, totalDvActual: 0 },
  },
});

const stage = (t: number, activated: string[] = []): StageMark => ({
  t,
  stage: 1,
  latitude: 0,
  longitude: 0,
  altitude: 0,
  activated,
  dropped: [],
});

function run(over: Partial<PredictionRun> = {}): PredictionRun {
  return {
    run: 0,
    weight: 0,
    draws: {},
    track: [],
    samples: [
      sample(0, 0, 0),
      sample(10, 4_000, 300),
      sample(20, 9_000, 100),
      sample(30, 6_000, 120),
      sample(40, 3_000, 140),
      sample(50, 800, 20),
    ],
    stages: [stage(2)],
    apex: { t: 20, altitude: 9_000 },
    outcome: {
      kind: "impact",
      t: 60,
      latitude: -0.1,
      longitude: -74,
      speed: 7,
    },
    steps: [],
    events: [],
    maxAngleOfAttack: 0,
    ...over,
  };
}

const NO_CHUTES = 0;

describe("summariseLanding", () => {
  it("places the touchdown in seconds from lift-off, with the speed it came down at", () => {
    const landing = summariseLanding(run(), [], NO_CHUTES);
    expect(landing.touchdown).toEqual({
      latitude: -0.1,
      longitude: -74,
      t: 58,
      speed: 7,
    });
  });

  it("carries the speed the craft survives touching down at beside the speed it came down at", () => {
    const landing = summariseLanding(
      run({
        outcome: {
          kind: "impact",
          t: 60,
          latitude: 0,
          longitude: 0,
          speed: 8.6,
          touchdownLimit: 7,
        },
      }),
      [],
      NO_CHUTES,
    );
    expect(landing.touchdown?.limit).toBe(7);
    expect(summariseLanding(run(), [], NO_CHUTES).touchdown).not.toHaveProperty(
      "limit",
    );
  });

  it("gives the spread across the drawn runs that came down, and counts those that did not", () => {
    const drawn = [
      run({
        weight: 1,
        outcome: { kind: "impact", t: 58, latitude: 0, longitude: 0, speed: 5 },
      }),
      run({
        weight: 1,
        outcome: { kind: "impact", t: 64, latitude: 0, longitude: 0, speed: 9 },
      }),
      run({ weight: 1, outcome: { kind: "flying", t: 70 } }),
    ];
    const landing = summariseLanding(run(), drawn, NO_CHUTES);
    expect(landing.landed).toBe(2);
    expect(landing.of).toBe(3);
    expect(landing.timeSpread).toEqual({ min: 56, max: 62 });
    expect(landing.speedSpread).toEqual({ min: 5, max: 9 });
  });

  it("traces the speed from the highest point to touchdown", () => {
    const landing = summariseLanding(run(), [], NO_CHUTES);
    expect(landing.descent.map((d) => d.altitude)).toEqual([
      9_000, 6_000, 3_000, 800,
    ]);
  });

  it("says nothing of touchdown or the descent for a run that does not come down", () => {
    const landing = summariseLanding(
      run({ outcome: { kind: "flying", t: 60 } }),
      [],
      NO_CHUTES,
    );
    expect(landing.touchdown).toBeUndefined();
    expect(landing.descent).toEqual([]);
    expect(landing.resting).toBeUndefined();
  });

  it("says the craft stays at rest for a run held on the ground from start to end", () => {
    const landing = summariseLanding(
      run({ outcome: { kind: "resting", t: 60 } }),
      [],
      NO_CHUTES,
    );
    expect(landing.resting).toBe("ground");
    expect(landing.touchdown).toBeUndefined();
  });

  it("says a craft held at rest from the pad stands on the pad", () => {
    const landing = summariseLanding(
      run({ outcome: { kind: "resting", t: 60 } }),
      [],
      NO_CHUTES,
      undefined,
      true,
    );
    expect(landing.resting).toBe("pad");
  });

  describe("parachutes", () => {
    it("has none for a craft that carries none", () => {
      expect(summariseLanding(run(), [], NO_CHUTES).chutes).toBeUndefined();
    });

    it("reads the first canopy to reach each state off the run, in seconds from lift-off", () => {
      const landing = summariseLanding(
        run({
          parachutes: [
            {
              t: 30,
              partId: "c1",
              state: "semi-deployed",
              altitude: 6_000,
              speed: 120,
            },
            {
              t: 35,
              partId: "c2",
              state: "semi-deployed",
              altitude: 5_000,
              speed: 110,
            },
            {
              t: 50,
              partId: "c1",
              state: "deployed",
              altitude: 800,
              speed: 20,
            },
          ],
        }),
        [],
        2,
      );
      expect(landing.chutes).toEqual({
        count: 2,
        semiDeployed: { t: 28, altitude: 6_000, speed: 120 },
        deployed: { t: 48, altitude: 800, speed: 20 },
      });
    });

    it("leaves a canopy shut when the run opened none", () => {
      const landing = summariseLanding(run(), [], 1);
      expect(landing.chutes).toEqual({ count: 1 });
    });
  });
});

describe("a run cut at the time limit", () => {
  it("says the landing was cut off, where a craft still flying says nothing of it", () => {
    const flying = run({ outcome: { kind: "flying", t: 60 } });
    const cut = run({ outcome: { kind: "flying", t: 60, timeCapped: true } });
    expect(summariseLanding(cut, [], NO_CHUTES).cut).toBe(true);
    expect(summariseLanding(flying, [], NO_CHUTES)).not.toHaveProperty("cut");
  });
});
