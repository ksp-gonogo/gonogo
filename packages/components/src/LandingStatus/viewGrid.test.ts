import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { sideView } from "./sideView";
import { type TouchdownReadings, touchdownInputsOf } from "./touchdownInputs";
import {
  circleOnGround,
  footprintAcross,
  heightField,
  joinedField,
  type SceneInputs,
  touchdownScene,
} from "./vesselView";

const SIZE = 24;
const MUN = 200_000;

/** Ground that rolls a little, with no two places alike. */
const ground = (x: number, y: number) =>
  800 + 40 * Math.sin(x / 900) + 25 * Math.cos(y / 700) + x / 400;

/** A square of `SIZE` heights of it about a middle. */
const heightsOver = (extent: number, east = 0, north = 0) =>
  Array.from({ length: SIZE * SIZE }, (_, i) => {
    const cell = extent / SIZE;
    return ground(
      east - extent / 2 + ((i % SIZE) + 0.5) * cell,
      north + extent / 2 - (Math.floor(i / SIZE) + 0.5) * cell,
    );
  });

/** A craft 36 degrees over a site 3 km ahead, whose own square of heights ends before the far side of the circle does. */
const shallow: SceneInputs = {
  driftMeters: 3_000,
  driftBearingDeg: 70,
  altitudeAsl: 3_000,
  aglMeters: 2_200,
  siteElevation: ground(0, 0),
  siteHeights: heightsOver(14_000),
  siteHeightsSize: SIZE,
  siteHeightsExtentMeters: 14_000,
  hasOcean: false,
  bodyRadiusMeters: MUN,
};
const VIEW = { east: 7_500, north: 2_700, extent: 24_000 };
const viewed: SceneInputs = {
  ...shallow,
  viewHeights: heightsOver(VIEW.extent, VIEW.east, VIEW.north),
  viewHeightsSize: SIZE,
  viewHeightsExtentMeters: VIEW.extent,
  viewHeightsEastMeters: VIEW.east,
  viewHeightsNorthMeters: VIEW.north,
};

const sceneOf = (inputs: SceneInputs) => {
  const scene = touchdownScene(inputs);
  if (!scene?.field) throw new Error("expected a surveyed scene");
  return { ...scene, field: scene.field };
};

/** The share of the rays spread over the circle that meet ground. */
const shareMet = (inputs: SceneInputs) => {
  const { meets, camera } = sceneOf(inputs);
  let met = 0;
  let all = 0;
  for (let x = -0.95; x <= 0.95; x += 0.1) {
    for (let y = -0.95; y <= 0.95; y += 0.1) {
      if (Math.hypot(x, y) > 1) continue;
      all++;
      if (meets(camera.ray(x, y))) met++;
    }
  }
  return met / all;
};

describe("a second square of heights over the circle's ground", () => {
  it("fills the part of the circle the square about the site does not reach", () => {
    expect(shareMet(shallow)).toBeLessThan(0.99);
    expect(shareMet(viewed)).toBe(1);
    expect(circleOnGround(sceneOf(viewed)).edge).toHaveLength(1);
  });

  it("is where it says it is, and gives the ground the same heights", () => {
    const { field } = sceneOf(viewed);
    for (const [x, y] of [
      [0, 0],
      [5_000, 2_000],
      [16_000, 9_000],
      [-3_000, -4_000],
    ]) {
      expect(field.elevationAt(x, y)).toBeCloseTo(ground(x, y), -1.3);
    }
    expect(field.bounds).toEqual({
      x0: -7_000,
      x1: VIEW.east + VIEW.extent / 2,
      y0: VIEW.north - VIEW.extent / 2,
      y1: VIEW.north + VIEW.extent / 2,
    });
  });

  it("is crossed from the side past the end of the square about the site", () => {
    const farthest = (inputs: SceneInputs) =>
      sceneOf(inputs).field.across(
        [0, 0, 0],
        [Math.sin((70 * Math.PI) / 180), Math.cos((70 * Math.PI) / 180), 0],
      )?.[1] ?? 0;
    expect(farthest(viewed)).toBeGreaterThan(1.5 * farthest(shallow));
  });
});

describe("two squares read as one", () => {
  const level = (height: number, extent: number, east: number) => {
    const field = heightField(
      Array.from({ length: SIZE * SIZE }, () => height),
      SIZE,
      extent,
      false,
      undefined,
      [east, 0],
    );
    if (!field) throw new Error("expected a field");
    return field;
  };
  const joined = joinedField(level(10, 1_000, 0), level(20, 100, 2_000));

  it("reads the finer whichever is given first", () => {
    const turned = joinedField(level(20, 100, 0), level(10, 1_000, 0));
    expect(turned.at(0, 0)).toBe(20);
    expect(turned.at(300, 0)).toBe(10);
  });

  it("reads the finer where it reaches, the wider elsewhere, and nothing between", () => {
    expect(joined.at(2_000, 0)).toBe(20);
    expect(joined.cellAt(2_000, 0)).toBeCloseTo(100 / SIZE);
    expect(joined.at(0, 0)).toBe(10);
    expect(joined.cellAt(0, 0)).toBeCloseTo(1_000 / SIZE);
    expect(joined.at(1_200, 0)).toBeNull();
  });

  it("is crossed from the first edge a line meets to the last", () => {
    expect(joined.across([-1_000, 0, 50], [1, 0, 0])).toEqual([500, 3_050]);
    expect(joined.across([0, 5_000, 50], [1, 0, 0])).toBeNull();
  });
});

describe("the side view of a craft low over ground it sees far along", () => {
  it("is no larger than the ground in it, with the viewpoint clear of that ground", () => {
    const low: SceneInputs = {
      ...shallow,
      driftMeters: 200,
      altitudeAsl: ground(0, 0) + 30,
      aglMeters: 30,
      siteHeights: Array<number>(SIZE * SIZE).fill(ground(0, 0)),
      siteHeightsExtentMeters: 12_000,
    };
    const scene = sceneOf(low);
    const view = sideView(scene, 70);
    if (!view) throw new Error("expected a side view");
    const reach = footprintAcross(circleOnGround(scene).around, 70);
    expect(reach).toBeGreaterThan(2_000);
    expect(view.frame.x1 - view.frame.x0).toBeLessThan(2 * reach);
  });
});

describe("where the square about the site lies", () => {
  const readings = (
    place: Partial<NonNullable<TouchdownReadings["landing"]>>,
  ) =>
    ({
      flight: {
        latitude: value("°", 60),
        longitude: value("°", 179.5),
        altitudeAsl: value("m", 3_000),
        altitudeTerrain: value("m", 2_000),
      },
      body: { radius: MUN },
      landing: {
        predictedLatitude: value("°", 60),
        predictedLongitude: value("°", 179.5),
        siteHeights: heightsOver(14_000, 500, -300).map((v) => value("m", v)),
        siteHeightsSize: value("count", SIZE),
        siteHeightsExtentMeters: value("m", 14_000),
        ...place,
      },
    }) as TouchdownReadings;
  const placed = (place: Parameters<typeof readings>[0]) =>
    touchdownInputsOf(readings(place), () => null);

  it("is measured from the site to the place it was read for, the short way round", () => {
    const perDegree = (Math.PI / 180) * MUN;
    const inputs = placed({
      siteHeightsLatitude: value("°", 59.5),
      siteHeightsLongitude: value("°", -179.5),
    });
    expect(inputs?.siteHeightsNorthMeters).toBeCloseTo(-perDegree / 2, 3);
    expect(inputs?.siteHeightsEastMeters).toBeCloseTo(perDegree / 2, 3);
  });

  it.each([
    ["an older mod does not send its place", {}],
    [
      "its place is null",
      { siteHeightsLatitude: null, siteHeightsLongitude: null },
    ],
  ])("is about the site where %s", (_, place) => {
    const inputs = placed(place);
    expect(inputs?.siteHeights).toHaveLength(SIZE * SIZE);
    expect(inputs?.siteHeightsEastMeters).toBeUndefined();
    expect(inputs?.siteHeightsNorthMeters).toBeUndefined();
  });

  it("gives the ground at its own place, and about the site without one", () => {
    const moved = {
      ...shallow,
      siteHeights: heightsOver(14_000, 500, -300),
    };
    const own = sceneOf({
      ...moved,
      siteHeightsEastMeters: 500,
      siteHeightsNorthMeters: -300,
    }).field;
    expect(own.elevationAt(2_000, 1_000)).toBeCloseTo(
      ground(2_000, 1_000),
      -1.3,
    );
    expect(own.bounds).toEqual({
      x0: -6_500,
      x1: 7_500,
      y0: -7_300,
      y1: 6_700,
    });
    expect(sceneOf(moved).field.bounds).toEqual({
      x0: -7_000,
      x1: 7_000,
      y0: -7_000,
      y1: 7_000,
    });
  });
});

describe("where the second square lies", () => {
  const readings = (longitude: number, viewLongitude: number) =>
    ({
      flight: {
        latitude: value("°", 60),
        longitude: value("°", longitude),
        altitudeAsl: value("m", 3_000),
        altitudeTerrain: value("m", 2_000),
      },
      body: { radius: MUN },
      landing: {
        predictedLatitude: value("°", 60),
        predictedLongitude: value("°", longitude),
        viewHeights: [1, 2, 3, 4].map((v) => value("m", v)),
        viewHeightsSize: value("count", 2),
        viewHeightsExtentMeters: value("m", 500),
        viewHeightsLatitude: value("°", 60.5),
        viewHeightsLongitude: value("°", viewLongitude),
      },
    }) as TouchdownReadings;
  const placed = (longitude: number, viewLongitude: number) =>
    touchdownInputsOf(readings(longitude, viewLongitude), () => null);

  it("is measured from the site, narrowed by its latitude and the short way round", () => {
    const perDegree = (Math.PI / 180) * MUN;
    for (const inputs of [placed(10, 11), placed(179.5, -179.5)]) {
      expect(inputs?.viewHeights).toEqual([1, 2, 3, 4]);
      expect(inputs?.viewHeightsExtentMeters).toBe(500);
      expect(inputs?.viewHeightsNorthMeters).toBeCloseTo(perDegree / 2, 3);
      expect(inputs?.viewHeightsEastMeters).toBeCloseTo(perDegree / 2, 3);
    }
  });

  it("is not drawn where the mod does not say", () => {
    const unplaced = readings(10, 11);
    if (unplaced.landing) unplaced.landing.viewHeightsLatitude = null;
    const inputs = touchdownInputsOf(unplaced, () => null);
    expect(inputs?.viewHeights).toBeUndefined();
  });
});
