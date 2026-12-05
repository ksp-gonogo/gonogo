import { registerStockBodies, value } from "@ksp-gonogo/sitrep-sdk";
import {
  type ConditionRun,
  closestApproach,
  evaluateCondition,
} from "./condition";

registerStockBodies();

type Sample = ConditionRun["samples"][number];

const sample = (
  t: number,
  altitude: number,
  extra: Partial<{
    body: string;
    periapsis: number;
    surfaceSpeed: number;
    orbitalSpeed: number;
  }> = {},
): Sample => ({
  t,
  body: extra.body ?? "Kerbin",
  flight: {
    altitudeAsl: altitude,
    surfaceSpeed: extra.surfaceSpeed ?? 0,
    orbitalSpeed: extra.orbitalSpeed ?? 0,
  },
  orbit: { apoapsis: altitude, periapsis: extra.periapsis ?? -500_000 },
});

const run = (
  samples: readonly Sample[],
  over: Partial<ConditionRun> = {},
): ConditionRun => ({
  samples,
  track: [],
  outcome: { kind: "flying", t: samples.at(-1)?.t ?? 0 },
  ...over,
});

/** Up to 100 km and back down: the altitude of a lob. */
const LOB = run(
  [0, 10, 20, 30, 40, 50, 60].map((t, i) =>
    sample(t, [0, 40_000, 80_000, 100_000, 80_000, 40_000, 0][i] ?? 0),
  ),
);

const above = (m: number, extra = {}) =>
  ({
    kind: "value",
    quantity: "altitude",
    op: ">=",
    value: value("m", m),
    ...extra,
  }) as const;

describe("a condition checked over a run", () => {
  it("is met at the first time the value holds", () => {
    expect(evaluateCondition(above(70_000), LOB)).toEqual({
      kind: "met",
      at: value("s", 20),
    });
  });

  it("is missed when the run never gets there", () => {
    expect(evaluateCondition(above(120_000), LOB)).toEqual({ kind: "missed" });
  });

  it("is met only once it has held for the hold time", () => {
    const held = evaluateCondition(
      above(70_000, { hold: value("s", 20) }),
      LOB,
    );
    expect(held).toEqual({ kind: "met", at: value("s", 40) });
    const short = evaluateCondition(
      above(70_000, { hold: value("s", 30) }),
      LOB,
    );
    expect(short).toEqual({ kind: "missed" });
  });

  it("counts an altitude only when the craft crosses it in the direction asked", () => {
    const down = {
      kind: "value",
      quantity: "altitude",
      op: "<=",
      value: value("m", 70_000),
      direction: "falling",
    } as const;
    expect(evaluateCondition(down, LOB)).toEqual({
      kind: "met",
      at: value("s", 50),
    });
    const startsAbove = run([sample(0, 90_000), sample(10, 95_000)]);
    expect(
      evaluateCondition(above(70_000, { direction: "rising" }), startsAbove),
    ).toEqual({ kind: "missed" });
    expect(evaluateCondition(above(70_000), startsAbove)).toEqual({
      kind: "met",
      at: value("s", 0),
    });
  });

  it("is unknown when the run stopped on an error before meeting it", () => {
    expect(
      evaluateCondition(above(120_000), { ...LOB, error: "no thrust" }),
    ).toEqual({ kind: "unknown" });
  });

  it("is unknown for a figure the run did not record", () => {
    const trackOnly = run([], {
      track: [{ t: 0, altitude: 10, latitude: 0, longitude: 0 }],
    });
    expect(
      evaluateCondition(
        {
          kind: "value",
          quantity: "surface speed",
          op: ">=",
          value: value("m/s", 100),
        },
        trackOnly,
      ),
    ).toEqual({ kind: "unknown" });
  });

  it("is unknown for a run that recorded nothing", () => {
    expect(evaluateCondition(above(1), run([]))).toEqual({ kind: "unknown" });
  });

  it("reads an altitude from a track when the run has no samples", () => {
    const trackOnly = run([], {
      track: [
        { t: 0, altitude: 0, latitude: 0, longitude: 0 },
        { t: 5, altitude: 80_000, latitude: 0, longitude: 0 },
      ],
    });
    expect(evaluateCondition(above(70_000), trackOnly)).toEqual({
      kind: "met",
      at: value("s", 5),
    });
  });

  it("holds an orbit while the craft is about the body with its periapsis above the air", () => {
    const orbiting = run([
      sample(0, 80_000, { periapsis: -100_000 }),
      sample(30, 90_000, { periapsis: 75_000 }),
    ]);
    const orbit = {
      kind: "orbit",
      body: "Kerbin",
      above: value("m", 70_000),
    } as const;
    expect(evaluateCondition(orbit, orbiting)).toEqual({
      kind: "met",
      at: value("s", 30),
    });
    expect(evaluateCondition({ ...orbit, body: "Mun" }, orbiting)).toEqual({
      kind: "missed",
    });
  });

  it("meets an all-of condition when every part holds together", () => {
    const band = {
      kind: "all",
      of: [above(30_000), { ...above(60_000), op: "<=" }],
    } as const;
    expect(evaluateCondition(band, LOB)).toEqual({
      kind: "met",
      at: value("s", 10),
    });
  });

  it("is met by a touchdown at or under the speed the craft survives, and missed above it", () => {
    const landed = { kind: "landed", body: "Kerbin" } as const;
    const touch = (speed: number) =>
      run([sample(0, 100)], {
        outcome: {
          kind: "impact",
          t: 90,
          latitude: 0,
          longitude: 0,
          speed,
          touchdownLimit: 12,
        },
      });
    for (const speed of [4, 12]) {
      expect(evaluateCondition(landed, touch(speed))).toEqual({
        kind: "met",
        at: value("s", 90),
      });
    }
    for (const speed of [12.5, 80]) {
      expect(evaluateCondition(landed, touch(speed))).toEqual({
        kind: "missed",
      });
    }
  });

  it("is unknown for a touchdown when the run did not work out what the craft survives", () => {
    const touch = run([sample(0, 100)], {
      outcome: { kind: "impact", t: 90, latitude: 0, longitude: 0, speed: 4 },
    });
    expect(evaluateCondition({ kind: "landed" }, touch)).toEqual({
      kind: "unknown",
    });
  });

  it("is missed by a run that does not come down, and by one that lands on another body", () => {
    expect(
      evaluateCondition({ kind: "landed" }, run([sample(0, 100)])),
    ).toEqual({ kind: "missed" });
    const onMun = run([sample(0, 100, { body: "Mun" })], {
      outcome: {
        kind: "impact",
        t: 90,
        latitude: 0,
        longitude: 0,
        speed: 1,
        touchdownLimit: 12,
      },
    });
    expect(
      evaluateCondition({ kind: "landed", body: "Kerbin" }, onMun),
    ).toEqual({ kind: "missed" });
  });
});

describe("the speed the game's speed objectives read", () => {
  const atLeast = (v: number) =>
    ({
      kind: "value",
      quantity: "vessel speed",
      op: ">=",
      value: value("m/s", v),
    }) as const;

  it("is the surface speed in the air, whatever the orbital speed is", () => {
    const r = run([
      sample(0, 0),
      sample(10, 30_000, { surfaceSpeed: 400, orbitalSpeed: 2_500 }),
      sample(20, 60_000, { surfaceSpeed: 900, orbitalSpeed: 2_900 }),
    ]);
    expect(evaluateCondition(atLeast(2_000), r)).toEqual({ kind: "missed" });
    expect(evaluateCondition(atLeast(800), r)).toEqual({
      kind: "met",
      at: value("s", 20),
    });
  });

  it("is the orbital speed once the craft is above the air, whatever the surface speed is", () => {
    const r = run([
      sample(0, 0),
      sample(20, 60_000, { surfaceSpeed: 900, orbitalSpeed: 1_900 }),
      sample(40, 90_000, { surfaceSpeed: 100, orbitalSpeed: 2_400 }),
    ]);
    expect(evaluateCondition(atLeast(2_000), r)).toEqual({
      kind: "met",
      at: value("s", 40),
    });
    expect(evaluateCondition(atLeast(3_000), r)).toEqual({ kind: "missed" });
  });

  it("is the surface speed on the last sample of a run that lands on a body with no air", () => {
    const r = run(
      [
        sample(0, 20_000, {
          body: "Mun",
          surfaceSpeed: 300,
          orbitalSpeed: 560,
        }),
        sample(30, 0, { body: "Mun", surfaceSpeed: 1, orbitalSpeed: 0 }),
      ],
      {
        outcome: {
          kind: "impact",
          t: 30,
          latitude: 0,
          longitude: 0,
          speed: 1,
          body: "Mun",
        },
      },
    );
    expect(evaluateCondition(atLeast(500), r)).toEqual({
      kind: "met",
      at: value("s", 0),
    });
    expect(
      evaluateCondition(
        { ...atLeast(1), op: "<=", value: value("m/s", 2) },
        run([r.samples[1] as Sample], { outcome: r.outcome }),
      ),
    ).toEqual({ kind: "met", at: value("s", 30) });
  });
});

describe("how near a run comes to a value condition", () => {
  it("is the highest figure for a floor and the lowest for a ceiling", () => {
    expect(closestApproach(above(200_000), LOB)).toEqual(value("m", 100_000));
    expect(
      closestApproach(
        { kind: "value", quantity: "altitude", op: "<=", value: value("m", 1) },
        LOB,
      ),
    ).toEqual(value("m", 0));
  });

  it("is nothing for a condition that is not a value comparison, or a body the run never visits", () => {
    expect(closestApproach({ kind: "landed" }, LOB)).toBeUndefined();
    expect(closestApproach(above(1, { body: "Mun" }), LOB)).toBeUndefined();
  });
});

describe("a run cut at the time limit", () => {
  const cut = run([sample(0, 0), sample(10, 1_000)], {
    outcome: { kind: "flying", t: 10, timeCapped: true },
  });

  it("leaves a condition it had not met unknown, where a whole run misses it", () => {
    const high = above(50_000);
    expect(evaluateCondition(high, cut)).toEqual({ kind: "unknown" });
    expect(
      evaluateCondition(high, run([sample(0, 0), sample(10, 1_000)])),
    ).toEqual({ kind: "missed" });
  });

  it("leaves a landing unknown", () => {
    expect(evaluateCondition({ kind: "landed" }, cut)).toEqual({
      kind: "unknown",
    });
  });

  it("still meets a condition it reached", () => {
    expect(evaluateCondition(above(500), cut).kind).toBe("met");
  });
});
