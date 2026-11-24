import { describe, expect, it } from "vitest";
import { stateAtEpoch } from "./state-at-epoch";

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
