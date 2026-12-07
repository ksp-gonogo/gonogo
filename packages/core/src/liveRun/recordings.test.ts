import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TargetKind } from "@ksp-gonogo/sitrep-sdk";
import { runFromRelay } from "@ksp-gonogo/sitrep-sdk/spine";
import { describe, expect, it } from "vitest";
import { flyRecording, type RecordingScene } from "./recording";

/**
 * Each recording is the live run the controller flies from one set of readings,
 * kept as the JSON the app relays a run to a station in, so a widget test in an
 * Uplink can read modelled figures the way the app does without a prediction of
 * its own. These tests fly every scene again and fail when the file kept no
 * longer matches. To write the files again after a change to the controller or
 * the prediction, run this file with GONOGO_RECORD=1, run biome on the files it wrote, and commit the result.
 */
const SCENES: Record<string, RecordingScene> = {
  /* A craft one minute past the periapsis of a strongly eccentric Kerbin orbit, 100 km up and climbing, read at game time 1000. */
  "space-weather-climb": {
    ut: 1000,
    orbit: {
      referenceBodyIndex: 1,
      sma: 5_000_000,
      ecc: 0.86,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 1000,
      mu: 3.5316e12,
      horizon: { kind: 1, trajectoryKind: 1 },
    },
    flight: {
      latitude: 0,
      longitude: 0,
      altitudeAsl: 100_000,
      altitudeAslCentreOfMass: 100_000,
      altitudeTerrain: 100_000,
      orbitalSpeed: 3_063,
    },
  },
  /* A craft coasting a near-circular 80 km Kerbin orbit, at periapsis at game time 40. */
  "kerbin-coast": {
    ut: 40,
    orbit: {
      referenceBodyIndex: 1,
      sma: 681_500,
      ecc: 0.005135,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 40,
      mu: 3.5316e12,
      horizon: { kind: 1, trajectoryKind: 1 },
    },
    flight: {
      latitude: 0,
      longitude: 0,
      altitudeAsl: 78_000,
      altitudeAslCentreOfMass: 78_000,
      altitudeTerrain: 78_000,
      orbitalSpeed: 2_290,
    },
  },
  /* The same orbit with the throttle held full and SAS on prograde, so the run burns. */
  "kerbin-steady-burn": {
    ut: 40,
    orbit: {
      referenceBodyIndex: 1,
      sma: 681_500,
      ecc: 0.005135,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 40,
      mu: 3.5316e12,
      horizon: { kind: 1, trajectoryKind: 1 },
    },
    flight: {
      latitude: 0,
      longitude: 0,
      altitudeAsl: 78_000,
      altitudeAslCentreOfMass: 78_000,
      altitudeTerrain: 78_000,
      orbitalSpeed: 2_290,
    },
    control: { throttle: 1 },
  },
  /* The coast with a craft 1 km higher on a circular orbit about 1.8 km ahead, set as the target. */
  "kerbin-target-ahead": {
    ut: 40,
    orbit: {
      referenceBodyIndex: 1,
      sma: 681_500,
      ecc: 0.005135,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: 0,
      epoch: 40,
      mu: 3.5316e12,
      horizon: { kind: 1, trajectoryKind: 1 },
    },
    flight: {
      latitude: 0,
      longitude: 0,
      altitudeAsl: 78_000,
      altitudeAslCentreOfMass: 78_000,
      altitudeTerrain: 78_000,
      orbitalSpeed: 2_290,
    },
    target: {
      kind: TargetKind.Vessel,
      vesselId: "target-craft",
      name: "Target Craft",
      orbit: {
        referenceBodyIndex: 1,
        sma: 682_500,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0.0026,
        epoch: 40,
      },
      relativePosition: { x: 0, y: 1_800, z: 1_000 },
      relativeVelocity: { x: 0, y: 0, z: 0 },
      sceneTurn: 0,
      sceneTurnsBelow: 0,
    },
  },
};

/* Tests run from the package folder. */
const fileOf = (name: string) =>
  join(process.cwd(), "src", "liveRun", "recordings", `${name}.json`);

/* Processors differ in the last digits of the same flight, so a number may differ from the one kept by this share of the larger of the two. A figure that is the small difference of two large ones, such as a speed near rest, can differ by more than that share of itself, so a gap under ABSOLUTE passes whatever the size. */
const RELATIVE = 1e-9;
const ABSOLUTE = 1e-8;

/** Where a flown run and the kept one differ: numbers past `RELATIVE`, and anything else (keys, list lengths, other values) at all. */
function differences(flown: unknown, kept: unknown, at: string): string[] {
  const apart = [`${at}: flew ${String(flown)}, kept ${String(kept)}`];
  if (typeof flown === "number" && typeof kept === "number") {
    const scale = Math.max(Math.abs(flown), Math.abs(kept));
    return Math.abs(flown - kept) <= Math.max(ABSOLUTE, RELATIVE * scale)
      ? []
      : apart;
  }
  if (!isBranch(flown) || !isBranch(kept)) return flown === kept ? [] : apart;
  if (Array.isArray(flown) !== Array.isArray(kept)) return apart;
  const keys = new Set([...Object.keys(flown), ...Object.keys(kept)]);
  return [...keys].flatMap((key) =>
    Object.hasOwn(flown, key) && Object.hasOwn(kept, key)
      ? differences(
          Reflect.get(flown, key),
          Reflect.get(kept, key),
          `${at}.${key}`,
        )
      : [`${at}.${key}: in one run only`],
  );
}

function isBranch(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

describe("the recorded live runs", () => {
  for (const [name, scene] of Object.entries(SCENES)) {
    it(`${name} is what the controller flies now`, async () => {
      const flown = await flyRecording(scene);
      if (process.env.GONOGO_RECORD === "1")
        writeFileSync(fileOf(name), `${JSON.stringify(flown)}\n`);
      expect(
        differences(
          JSON.parse(JSON.stringify(flown)),
          JSON.parse(readFileSync(fileOf(name), "utf8")),
          name,
        ),
      ).toEqual([]);
    }, 120_000);
  }

  it("space-weather-climb has the craft past 1,400 km twenty minutes on", () => {
    const run = runFromRelay(
      JSON.parse(readFileSync(fileOf("space-weather-climb"), "utf8")),
    );
    const altitude = run.stateAt(2_200)?.altitudeAsl ?? 0;
    expect(altitude).toBeGreaterThan(1_400_000);
    expect(altitude).toBeLessThan(1_700_000);
  });

  it("kerbin-steady-burn gains speed where kerbin-coast keeps it", () => {
    const at = (name: string) =>
      runFromRelay(JSON.parse(readFileSync(fileOf(name), "utf8"))).stateAt(100);
    const burning = at("kerbin-steady-burn")?.orbitalSpeed ?? 0;
    const coasting = at("kerbin-coast")?.orbitalSpeed ?? 0;
    expect(burning).toBeGreaterThan(coasting + 10);
  });

  it("kerbin-target-ahead places the target relative to the craft", () => {
    const run = runFromRelay(
      JSON.parse(readFileSync(fileOf("kerbin-target-ahead"), "utf8")),
    );
    expect(run.targetAt?.(100)?.id).toBe("target-craft");
  });
});
