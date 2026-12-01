import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
};

/* Tests run from the package folder. */
const fileOf = (name: string) =>
  join(process.cwd(), "src", "liveRun", "recordings", `${name}.json`);

describe("the recorded live runs", () => {
  for (const [name, scene] of Object.entries(SCENES)) {
    it(`${name} is what the controller flies now`, async () => {
      const flown = await flyRecording(scene);
      if (process.env.GONOGO_RECORD === "1")
        writeFileSync(fileOf(name), `${JSON.stringify(flown)}\n`);
      expect(flown).toEqual(JSON.parse(readFileSync(fileOf(name), "utf8")));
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
});
