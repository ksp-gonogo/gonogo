import { value } from "@ksp-gonogo/sitrep-sdk";
import { type ConditionRun, evaluateCondition } from "./condition";

type Sample = ConditionRun["samples"][number];

const sample = (
  t: number,
  altitude: number,
  extra: Partial<{
    body: string;
    periapsis: number;
    surfaceSpeed: number;
  }> = {},
): Sample => ({
  t,
  body: extra.body ?? "Kerbin",
  flight: {
    altitudeAsl: altitude,
    surfaceSpeed: extra.surfaceSpeed ?? 0,
    orbitalSpeed: 0,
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
