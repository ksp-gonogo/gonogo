import { publishedFigure } from "@ksp-gonogo/sitrep-sdk/spine";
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

  it("names each figure that is outside, with its miss, the spread and what the run was unsure by", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("air", 5, { altitudeAsl: 3, orbitalSpeed: 0.2 });
    expect(
      envelope.outsideBy(
        "air",
        8,
        { altitudeAsl: 4.5, orbitalSpeed: 0.1 },
        { altitudeAsl: 1 },
      ),
    ).toEqual([{ figure: "altitudeAsl", miss: 4.5, spread: 3, unsure: 1 }]);
  });

  it("allows a figure what the run is unsure of it by, and no other figure", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("air", 5, { altitudeAsl: 3, orbitalSpeed: 0.2 });
    const unsure = { altitudeAsl: 1 };
    expect(envelope.outside("air", 8, { altitudeAsl: 4 }, unsure)).toBe(false);
    expect(envelope.outside("air", 8, { altitudeAsl: 4.1 }, unsure)).toBe(true);
    expect(envelope.outside("air", 8, { orbitalSpeed: 0.3 }, unsure)).toBe(
      true,
    );
  });

  it("is never outside for a miss that creeps up with each reading and is no more than the run is unsure by", () => {
    const envelope = new ResidualEnvelope();
    let miss = 0.014;
    let outside = 0;
    let outsideIfSure = 0;
    /* A height drawn straight between two samples misses by an amount that follows the radial pull on the craft, which rose from 0.014 to 0.074 m/s2 over ten minutes of readings a second apart, each a new largest. */
    for (let reading = 0; reading < 600; reading++) {
      const residuals = { altitudeAsl: miss };
      if (envelope.outside("vacuum", 1.04, residuals, { altitudeAsl: miss }))
        outside++;
      if (envelope.outside("vacuum", 1.04, residuals)) outsideIfSure++;
      envelope.record("vacuum", 1.04, residuals);
      miss *= 1.0028;
    }
    expect(miss).toBeGreaterThan(0.07);
    expect(outside).toBe(0);
    expect(outsideIfSure).toBe(599);
  });

  it("drops a measurement that can never change an answer", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("air", 2, { altitudeAsl: 5 });
    envelope.record("air", 9, { altitudeAsl: 4 });
    expect(envelope.spreadAt("air", 9)).toEqual({ altitudeAsl: 5 });
  });

  it("keeps steps by the span of leads measured, and not one for every reading", () => {
    const envelope = new ResidualEnvelope();
    /* A miss that grows with every reading, read each second for an hour. */
    for (let lead = 1; lead <= 3600; lead++)
      envelope.record("coast", lead, { altitudeAsl: lead / 100 });
    const hour = envelope.export()["coast\0altitudeAsl"].length;
    expect(hour).toBeLessThan(100);
    for (let lead = 1; lead <= 3600; lead += 0.25)
      envelope.record("coast", lead, { altitudeAsl: lead / 100 });
    /* Four times the readings fill in only where two steps stood more than a tenth apart. */
    expect(envelope.export()["coast\0altitudeAsl"].length).toBeLessThan(
      2 * hour,
    );
    expect(envelope.spreadAt("coast", 3600)).toEqual({ altitudeAsl: 36 });
  });

  it("counts a reading a little further ahead than a step at that step, so the spread there is no narrower", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("coast", 100, { altitudeAsl: 1 });
    envelope.record("coast", 105, { altitudeAsl: 3 });
    expect(envelope.export()["coast\0altitudeAsl"]).toEqual([
      { lead: 100, residual: 3 },
    ]);
  });

  it("says how far ahead a figure was measured where the miss there raised nothing", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("coast", 10, { altitudeAsl: 2 });
    envelope.record("coast", 100, { altitudeAsl: 1 });
    envelope.record("coast", 400, { altitudeAsl: 0.5 });
    expect(envelope.export()["coast\0altitudeAsl"]).toEqual([
      { lead: 10, residual: 2 },
      { lead: 400, residual: 2 },
    ]);
  });

  it("forgets everything when cleared", () => {
    const envelope = new ResidualEnvelope();
    envelope.record("air", 2, { altitudeAsl: 5 });
    envelope.clear();
    expect(envelope.spreadAt("air", 9)).toBeUndefined();
  });

  it("keeps the miss of a published field beside the figures of the run, by the field", () => {
    const envelope = new ResidualEnvelope();
    const figure = publishedFigure("science.lab", "storedScience");
    envelope.record("coast", 10, { altitudeAsl: 2, [figure]: 0.05 });
    envelope.record("coast", 30, { [figure]: 0.2 });
    expect(envelope.spreadAt("coast", 20)).toEqual({
      altitudeAsl: 2,
      [figure]: 0.05,
    });
    expect(envelope.spreadAt("coast", 30)?.[figure]).toBe(0.2);
    expect(envelope.export()[`coast\0${figure}`]).toHaveLength(2);
  });
});
