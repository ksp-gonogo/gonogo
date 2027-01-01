import { describe, expect, it } from "vitest";
import { type SceneInputs, touchdownScene } from "./vesselView";

/*
 * Where the circle falls on level ground, held to `mod/golden-fixtures/landing-view.json`.
 * The mod reads the second grid of heights over the circle it works out for itself,
 * and `LandingViewGridTests.cs` holds that one to the same file. A change to the
 * camera fails here until the file is written again with `-u`, and then fails there
 * until the mod agrees.
 */
const CASES: Record<string, SceneInputs> = {
  "straight down": {
    driftMeters: 0,
    driftBearingDeg: 90,
    altitudeAsl: 1_200,
    aglMeters: 1_200,
    siteElevation: 0,
    bodyRadiusMeters: 200_000,
  },
  "steep, high ground": {
    driftMeters: 400,
    driftBearingDeg: 210,
    altitudeAsl: 3_900,
    aglMeters: 1_100,
    siteElevation: 2_800,
    bodyRadiusMeters: 200_000,
  },
  "slanting north-east": {
    driftMeters: 5_000,
    driftBearingDeg: 40,
    altitudeAsl: 5_500,
    aglMeters: 5_200,
    siteElevation: 300,
    bodyRadiusMeters: 600_000,
  },
  "craft over ground lower than the site": {
    driftMeters: 900,
    driftBearingDeg: 300,
    altitudeAsl: 1_500,
    aglMeters: 1_400,
    siteElevation: 250,
    bodyRadiusMeters: 200_000,
  },
  "small body": {
    driftMeters: 1_500,
    driftBearingDeg: 130,
    altitudeAsl: 2_500,
    aglMeters: 2_500,
    siteElevation: 0,
    bodyRadiusMeters: 60_000,
  },
  "near the ground": {
    driftMeters: 12,
    driftBearingDeg: 180,
    altitudeAsl: 620,
    aglMeters: 20,
    siteElevation: 600,
    bodyRadiusMeters: 600_000,
  },
};

const RAYS = 720;
const to = (places: number, v: number) => Number(v.toFixed(places));

function circleOf(inputs: SceneInputs) {
  const scene = touchdownScene(inputs);
  if (!scene) throw new Error("expected a scene");
  const met = Array.from({ length: RAYS }, (_, i) => {
    const a = (2 * Math.PI * i) / RAYS;
    const at = scene.meets(scene.camera.ray(Math.cos(a), Math.sin(a)));
    if (!at) throw new Error("expected every ray to meet the ground");
    return at;
  });
  const east = met.map(([x]) => x);
  const north = met.map(([, y]) => y);
  return {
    fov: to(4, scene.fov),
    west: to(1, Math.min(...east)),
    east: to(1, Math.max(...east)),
    south: to(1, Math.min(...north)),
    north: to(1, Math.max(...north)),
  };
}

describe("the circle the mod reads ground over", () => {
  it("is the one drawn here", async () => {
    const drawn = Object.fromEntries(
      Object.entries(CASES).map(([name, inputs]) => [
        name,
        { ...inputs, ...circleOf(inputs) },
      ]),
    );
    await expect(`${JSON.stringify(drawn, null, 2)}\n`).toMatchFileSnapshot(
      "../../../../mod/golden-fixtures/landing-view.json",
    );
  });
});
