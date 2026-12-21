import { type LiveRunState, stateAtEpoch } from "@ksp-gonogo/sitrep-sdk/spine";
import { describe, expect, it } from "vitest";
import { excusedAtMost } from "./mistimed";

const MU = 3.5316e12;
const KERBIN_RADIUS = 600_000;

/** A run that coasts on one orbit from the low point it passes at game time zero, whatever the regime it is asked in. */
const coasting = (sma: number, ecc: number) => {
  const rate = Math.sqrt(MU / Math.abs(sma) ** 3);
  const stateAt = (ut: number): LiveRunState | undefined => {
    const orbit = {
      sma,
      ecc,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: rate * ut,
      mu: MU,
    };
    const there = stateAtEpoch({ ...orbit, epoch: ut });
    if (!there) return undefined;
    return {
      ...orbit,
      altitudeAsl: Math.hypot(...there.pos) - KERBIN_RADIUS,
      orbitalSpeed: Math.hypot(...there.vel),
      referenceBodyIndex: 1,
    } as LiveRunState;
  };
  return { startUt: 0, endUt: 2_000, stateAt };
};

/** A run whose height and speed change at steady rates on an orbit that stays as it is. */
const climbing = (climb: number, gain: number) => {
  const still = coasting(700_000, 0).stateAt(0);
  if (!still) throw new Error("the orbit gives no place");
  return {
    startUt: 0,
    endUt: 2_000,
    stateAt: (ut: number): LiveRunState => ({
      ...still,
      altitudeAsl: 20_000 + climb * ut,
      orbitalSpeed: 1500 + gain * ut,
    }),
  };
};

describe("the most a run may be excused for mistiming the craft", () => {
  it("is the place the craft travels through in a second, seen from the body's centre, on an escape far from the body", () => {
    /* Leaving Kerbin at about 3 km/s: the orbit's size is under 400 km while the craft is tens of thousands of kilometres out. */
    const run = coasting(-392_000, 2.8);
    const at = 13_000;
    const state = run.stateAt(at);
    if (!state) throw new Error("the run gives no state");
    const out = state.altitudeAsl + KERBIN_RADIUS;
    expect(out).toBeGreaterThan(30_000_000);
    const turned = excusedAtMost(run, at, "coast").meanAnomalyAtEpoch ?? 0;
    /* Seen from the centre the craft moves across by its speed across the line to the centre, a small share of the speed it leaves at. */
    const there = stateAtEpoch({ ...state, epoch: at });
    if (!there) throw new Error("the orbit gives no place");
    const [x, y, z] = there.pos;
    const [u, v, w] = there.vel;
    const across =
      Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u) / out;
    expect(across).toBeLessThan(state.orbitalSpeed / 10);
    expect((turned * out) / across).toBeCloseTo(1, 2);
  });

  it("is the place the craft travels through in a second on a round orbit", () => {
    const run = coasting(700_000, 0);
    const state = run.stateAt(500);
    const turned = excusedAtMost(run, 500, "coast").meanAnomalyAtEpoch ?? 0;
    expect(turned * 700_000).toBeCloseTo(state?.orbitalSpeed ?? 0, 3);
  });

  /** What gravity adds to the speed of a craft on the fixture's orbit in one step of the game's physics. */
  const STEPPED = (MU / 700_000 ** 2) * 0.02;

  it("is the height the run climbs through in a second in the air, however fast the craft flies", () => {
    const most = excusedAtMost(climbing(30, 0), 100, "air");
    expect(most.altitudeAsl).toBeCloseTo(30, 6);
    expect(most.orbitalSpeed).toBeCloseTo(STEPPED, 6);
  });

  it("is the speed the run gains in a second under thrust", () => {
    const most = excusedAtMost(climbing(0, 0.5), 100, "thrust");
    expect(most.orbitalSpeed).toBeCloseTo(0.5, 6);
    expect(most.altitudeAsl).toBeCloseTo(STEPPED, 6);
  });

  it("is what gravity adds in one physics step for a craft the run keeps where it is while it hovers or flies level", () => {
    for (const regime of ["air", "thrust"]) {
      const most = excusedAtMost(climbing(0, 0), 100, regime);
      expect(most.orbitalSpeed).toBeCloseTo(STEPPED, 6);
      expect(most.altitudeAsl).toBeCloseTo(STEPPED, 6);
    }
    /* On Kerbin that is under a fifth of a metre a second. */
    expect(STEPPED).toBeGreaterThan(0.1);
    expect(STEPPED).toBeLessThan(0.2);
  });

  it("is four times that where physics warp makes each step four times as long", () => {
    const most = excusedAtMost(climbing(0, 0), 100, "air", 0.08);
    expect(most.orbitalSpeed).toBeCloseTo(4 * STEPPED, 6);
    expect(most.altitudeAsl).toBeCloseTo(4 * STEPPED, 6);
  });

  it("sets no most to the height or speed of a craft at rest on the ground, whose place is all that says it has moved", () => {
    const most = excusedAtMost(climbing(0, 0), 100, "rest");
    expect(most.orbitalSpeed).toBe(Number.POSITIVE_INFINITY);
    expect(most.altitudeAsl).toBe(Number.POSITIVE_INFINITY);
    expect(most.meanAnomalyAtEpoch).toBeLessThan(1e-3);
  });

  it("is the height and speed that leave a craft coasting round a closed orbit a second early or late by the run's end", () => {
    const run = coasting(700_000, 0);
    const most = excusedAtMost(run, 500, "coast");
    /* The run ends 1500 s on, under a turn away, so the turn is what counts. */
    const period = 2 * Math.PI * Math.sqrt(700_000 ** 3 / MU);
    expect(period).toBeGreaterThan(1500);
    expect(most.altitudeAsl).toBeCloseTo(700_000 / (3 * period), 6);
    expect(most.orbitalSpeed).toBeCloseTo(
      (run.stateAt(500)?.orbitalSpeed ?? 0) / (3 * period),
      6,
    );
    /* Over three turns of the same orbit it is a third of that. */
    const longer = excusedAtMost(
      { ...run, endUt: 500 + 3 * period },
      500,
      "coast",
    );
    expect(longer.altitudeAsl).toBeCloseTo(700_000 / (9 * period), 6);
  });

  it("looks only after the reading where the run began less than a second before it", () => {
    const most = excusedAtMost(climbing(30, 0), 0.5, "air");
    expect(most.altitudeAsl).toBeCloseTo(30, 6);
  });

  it("is nothing where the run gives no state", () => {
    expect(
      excusedAtMost(
        { startUt: 0, endUt: 10, stateAt: () => undefined },
        5,
        "air",
      ),
    ).toEqual({});
  });
});
