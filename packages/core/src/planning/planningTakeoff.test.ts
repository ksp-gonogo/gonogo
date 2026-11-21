// @vitest-environment node
import type { PredictionRun, Takeoff } from "@ksp-gonogo/prediction";
import { describe, expect, it } from "vitest";
import { summariseTakeoff } from "./planningTakeoff";

const roll = (end: number, top: number) =>
  [0, 1, 2, 3, 4].map((i) => ({
    t: i,
    along: (end * i) / 4,
    speed: (top * i) / 4,
    height: i === 4 ? 10 : 0,
  }));

const run = (
  weight: number,
  takeoff: Takeoff | undefined,
  outcome: PredictionRun["outcome"] = { kind: "flying", t: 20 },
): Pick<PredictionRun, "weight" | "takeoff" | "outcome"> => ({
  weight,
  takeoff,
  outcome,
});

const lifted = (distance: number, speed: number): Takeoff => ({
  liftOffAt: 12,
  distance,
  liftOffSpeed: speed,
  runwayLeft: 2_500 - distance,
  rotated: true,
  willNotRotate: false,
  tailStrike: false,
  profile: roll(distance, speed),
});

const stuck: Takeoff = {
  distance: 2_500,
  runwayLeft: 0,
  rotated: false,
  willNotRotate: true,
  tailStrike: false,
  profile: roll(2_500, 120),
};

describe("the summary of a take-off prediction", () => {
  it("is absent for a craft that did not start on a runway", () => {
    expect(summariseTakeoff({ runs: [run(0, undefined)] as never })).toBe(
      undefined,
    );
  });

  it("counts the drawn runs that ended each way", () => {
    const summary = summariseTakeoff({
      runs: [
        run(0, lifted(400, 68)),
        run(1, lifted(380, 66)),
        run(1, lifted(450, 71)),
        run(1, stuck, { kind: "off-runway", t: 40, speed: 120 }),
      ] as never,
    });
    expect(summary).toMatchObject({
      of: 3,
      willNotRotate: 1,
      tailStrike: 0,
      offRunway: 1,
    });
    expect(summary?.main.distance).toBe(400);
  });

  it("shades the speed between the slowest and fastest drawn run at each distance along the runway", () => {
    const summary = summariseTakeoff({
      runs: [
        run(0, lifted(400, 68)),
        run(1, lifted(380, 60)),
        run(1, lifted(450, 80)),
      ] as never,
    });
    const at = (curve: readonly { x: number; y: number }[], x: number) =>
      curve.find((p) => Math.abs(p.x - x) < 1e-6)?.y;
    const { speed } = summary ?? { speed: undefined };
    expect(speed?.low[0]).toEqual({ x: 0, y: 0 });
    /* The longest roll sets the end of the axis, and only it reaches there. */
    expect(speed?.high.at(-1)).toEqual({ x: 450, y: 80 });
    expect(speed?.low.at(-1)).toEqual({ x: 450, y: 80 });
    expect(at(speed?.low ?? [], 225)).toBeCloseTo(
      Math.min((60 * 225) / 380, (80 * 225) / 450),
      1,
    );
    expect(at(speed?.high ?? [], 225)).toBeGreaterThan(
      at(speed?.low ?? [], 225) ?? 0,
    );
    /* The main run is drawn only as far as it went. */
    expect(speed?.main.at(-1)?.x).toBeLessThanOrEqual(400);
  });

  it("says why a main run that does not lift off does not: its nose, or the runway", () => {
    const off = { kind: "off-runway", t: 40, speed: 120 } as const;
    const nose = summariseTakeoff({ runs: [run(0, stuck, off)] as never });
    expect(nose?.cause).toBe("nose");
    const slow = summariseTakeoff({
      runs: [run(0, { ...stuck, willNotRotate: false }, off)] as never,
    });
    expect(slow?.cause).toBe("slow");
    const up = summariseTakeoff({ runs: [run(0, lifted(400, 68))] as never });
    expect(up?.cause).toBeUndefined();
  });

  it("reads the main run alone until a drawn run has flown", () => {
    const summary = summariseTakeoff({
      runs: [run(0, lifted(400, 68))] as never,
    });
    expect(summary).toMatchObject({ of: 1, offRunway: 0 });
    expect(summary?.speed.low.length).toBeGreaterThan(0);
  });
});
