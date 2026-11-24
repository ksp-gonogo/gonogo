import { describe, expect, it } from "vitest";
import { ResidualEnvelope } from "./envelope";

describe("the measured spread of a live run", () => {
  it("has no spread before anything is measured", () => {
    const envelope = new ResidualEnvelope();
    expect(envelope.spreadAt("air", 5)).toBeUndefined();
  });

  it("is the largest difference measured at that lead or nearer", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("air", 2, { altitudeAsl: 1 });
    envelope.record("air", 10, { altitudeAsl: 4 });
    envelope.record("air", 6, { altitudeAsl: 2 });
    expect(envelope.spreadAt("air", 1)).toBeUndefined();
    expect(envelope.spreadAt("air", 2)).toEqual({ altitudeAsl: 1 });
    expect(envelope.spreadAt("air", 7)).toEqual({ altitudeAsl: 2 });
    expect(envelope.spreadAt("air", 600)).toEqual({ altitudeAsl: 4 });
  });

  it("never falls as the lead grows, whatever order the readings came in", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("coast", 30, { orbitalSpeed: 5 });
    envelope.record("coast", 3, { orbitalSpeed: 9 });
    const at = (lead: number) => envelope.spreadAt("coast", lead)?.orbitalSpeed;
    expect(at(3)).toBe(9);
    expect(at(30)).toBe(9);
    expect(at(300)).toBe(9);
  });

  it("keeps a regime's measurements apart from another's", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("air", 5, { altitudeAsl: 50 });
    expect(envelope.spreadAt("coast", 5)).toBeUndefined();
  });

  it("leaves a figure out where it was never measured, rather than giving it zero", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("air", 5, { altitudeAsl: 3 });
    expect(envelope.spreadAt("air", 5)).toEqual({ altitudeAsl: 3 });
    expect(envelope.spreadAt("air", 5)).not.toHaveProperty("orbitalSpeed");
  });

  it("calls a reading outside only when it is wider than what was measured before it", () => {
    const envelope = new ResidualEnvelope();
    expect(envelope.outside("air", 5, { altitudeAsl: 100 })).toBe(false);
    envelope.record("air", 5, { altitudeAsl: 3 });
    expect(envelope.outside("air", 8, { altitudeAsl: 3 })).toBe(false);
    expect(envelope.outside("air", 8, { altitudeAsl: 3.5 })).toBe(true);
    expect(envelope.outside("air", 2, { altitudeAsl: 100 })).toBe(false);
  });

  it("drops a measurement that can never change an answer", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("air", 2, { altitudeAsl: 5 });
    envelope.record("air", 9, { altitudeAsl: 4 });
    expect(envelope.spreadAt("air", 9)).toEqual({ altitudeAsl: 5 });
  });

  it("forgets everything when cleared", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("air", 2, { altitudeAsl: 5 });
    envelope.clear();
    expect(envelope.spreadAt("air", 9)).toBeUndefined();
  });
});
