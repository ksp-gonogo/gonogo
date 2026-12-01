import type { TrackPoint } from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import {
  type ContactWorld,
  contactBands,
  contactSeries,
  outOfContactBetween,
  sweepContacts,
} from "./commsContacts";

const KERBIN = 600_000;
const world: ContactWorld = {
  body: "Kerbin",
  radius: KERBIN,
  occludingRadius: KERBIN * 0.75,
  stations: [{ name: "KSC", latitude: 0, longitude: 0, altitude: 0 }],
  occluders: [],
  hasAntenna: true,
};
/* One orbit sampled every 10 s, with 100-260 s (160 s, in contact), 600-700 s (100 s, the control) and 1700-1900 s (200 s, out of contact) left unsampled. */
const drop = (t: number) =>
  (t > 100 && t < 260) || (t > 600 && t < 700) || (t > 1700 && t < 1900);
const track: TrackPoint[] = Array.from({ length: 361 }, (_, i) => ({
  t: i * 10,
  latitude: 0,
  longitude: ((i + 180) % 360) - 180,
  altitude: 100_000,
})).filter((p) => !drop(p.t));
const LONG = [
  { from: 100, to: 260 },
  { from: 1700, to: 1900 },
];
const overlaps = (a: number, b: number, g: { from: number; to: number }) =>
  a < g.to && b > g.from;

describe("a stretch between samples further apart than 120 s", () => {
  const c = sweepContacts(world, track, 0);

  it("is not known, and a gap under 120 s is swept as usual", () => {
    expect(c.notKnown).toEqual(LONG);
    const control = c.spans.find((s) => s.startUt <= 600 && 700 <= s.endUt);
    expect(control?.inContact).toBe(true);
  });

  it("is left out of the covered time, the contact time and the losses", () => {
    expect(c.coveredSeconds).toBe(3600 - 160 - 200);
    for (const g of LONG)
      expect(
        c.spans.some((s) => s.inContact && overlaps(s.startUt, s.endUt, g)),
      ).toBe(false);
    const known = c.spans.filter(
      (s) => !LONG.some((g) => g.from === s.startUt && g.to === s.endUt),
    );
    const lost = known
      .filter((s) => !s.inContact)
      .reduce((n, s) => n + s.endUt - s.startUt, 0);
    expect(c.contactSeconds + lost).toBeCloseTo(c.coveredSeconds, 6);
    expect(c.lossCount).toBe(1);
    expect(c.longestGapSeconds).toBeLessThan(800);
    for (const g of LONG) expect(outOfContactBetween(c, g.from, g.to)).toBe(0);
  });

  it("is drawn on the Timeline as not known, and no loss band reaches into it or names its edges", () => {
    const bands = contactBands(c);
    for (const g of LONG) {
      expect(bands).toContainEqual({
        startUt: g.from,
        endUt: g.to,
        label: "Contact not known",
        tone: "caution",
        notKnown: true,
      });
      for (const b of bands.filter((b) => !b.notKnown)) {
        expect(overlaps(b.startUt, b.endUt, g)).toBe(false);
        if (b.endUt === g.from) expect(b.endLabel).toBe("Contact not known");
        if (b.startUt === g.to) expect(b.label).toBe("No contact");
      }
    }
  });

  it("is drawn in the Flight Plan comms charts as not known, never as a link or as no contact", () => {
    const s = contactSeries(c, 0);
    if (!s) throw new Error("no series");
    const runs = (p: { x: number[]; breaks: number[] }) => {
      const starts = [0, ...p.breaks];
      return starts.map((from, k) => p.x.slice(from, starts[k + 1]));
    };
    const min = (g: { from: number; to: number }) => ({
      from: g.from / 60,
      to: g.to / 60,
    });
    for (const g of LONG.map(min)) {
      for (const line of s.line)
        for (const run of runs(line.points))
          expect(
            run.some((x, i) => i > 0 && run[i - 1] <= g.from && x >= g.to),
          ).toBe(false);
      for (const run of [
        ...runs(s.noContact),
        ...s.rows.flatMap((r) => runs(r.band)),
      ])
        expect(overlaps(run[0], run[run.length - 1], g)).toBe(false);
      expect(
        runs(s.notKnown).some(
          (r) => r[0] === g.from && r[r.length - 1] === g.to,
        ),
      ).toBe(true);
    }
    expect(
      s.line.find((l) => l.carrier === undefined)?.notKnown,
    ).toBeUndefined();
  });
});
