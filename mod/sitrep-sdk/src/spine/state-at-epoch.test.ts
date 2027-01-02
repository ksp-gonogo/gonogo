import { describe, expect, it } from "vitest";
import { orbitStateNow } from "./orbit-states";
import { seedAtEpoch, stateAtEpoch } from "./state-at-epoch";

const KERBIN_MU = 3.5316e12;

describe("stateAtEpoch", () => {
  it("places a circular orbit's craft at its radius, moving at circular speed, at the epoch itself", () => {
    const state = stateAtEpoch({
      sma: 700_000,
      ecc: 0,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 1234,
      mu: KERBIN_MU,
    });
    if (state === null) throw new Error("no state");
    expect(state.ut).toBe(1234);
    expect(state.pos[0]).toBeCloseTo(700_000, 3);
    expect(state.pos[1]).toBeCloseTo(0, 3);
    expect(Math.hypot(...state.vel)).toBeCloseTo(
      Math.sqrt(KERBIN_MU / 700_000),
      6,
    );
  });

  it("reads the angles in degrees", () => {
    const state = stateAtEpoch({
      sma: 700_000,
      ecc: 0,
      inc: 90,
      lan: 0,
      argPe: 90,
      meanAnomalyAtEpoch: 0,
      epoch: 0,
      mu: KERBIN_MU,
    });
    if (state === null) throw new Error("no state");
    expect(state.pos[2]).toBeCloseTo(700_000, 3);
  });

  it("has no state for a parabolic orbit or one about a body with no gravity", () => {
    const base = {
      sma: 700_000,
      ecc: 0.1,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 0,
      mu: KERBIN_MU,
    };
    expect(stateAtEpoch({ ...base, ecc: 1 })).toBeNull();
    expect(stateAtEpoch({ ...base, mu: 0 })).toBeNull();
  });
});

/* What the game reports for a craft standing on the ground: no orbit at all. */
const AT_REST = {
  sma: 0,
  ecc: 1,
  inc: 90.097,
  lan: 157.794,
  argPe: 90,
  meanAnomalyAtEpoch: 0,
  epoch: 78556.76,
};

describe("a craft at rest, reported as a parabolic orbit of no size", () => {
  it("seeds nothing", () => {
    expect(seedAtEpoch({ ...AT_REST, mu: KERBIN_MU })).toBeNull();
  });

  it("has no state among the orbits placed from the provider's paths", () => {
    expect(
      orbitStateNow(
        { ...AT_REST, mu: KERBIN_MU, referenceBodyIndex: 1 },
        78600,
        undefined,
      ),
    ).toBeNull();
  });
});
