import { value } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { courseAtSite, greatCircle, offsetTo } from "./geo";
import { sideView } from "./sideView";
import { type TouchdownReadings, touchdownInputsOf } from "./touchdownInputs";
import {
  awayFrom,
  circleOnGround,
  footprintAcross,
  heightField,
  joinedField,
  northTurnOf,
  type SceneInputs,
  touchdownScene,
} from "./vesselView";

/** Where the mod's `LandingTerrain.Offset` puts a point so far east and north of a place. */
function placeAt(
  from: { latitude: number; longitude: number },
  east: number,
  north: number,
  radius: number,
): [latitude: number, longitude: number] {
  const deg = Math.PI / 180;
  const away = Math.hypot(east, north) / radius;
  const way = Math.atan2(east, north);
  const lat = from.latitude * deg;
  const sin =
    Math.sin(lat) * Math.cos(away) +
    Math.cos(lat) * Math.sin(away) * Math.cos(way);
  const turn = Math.atan2(
    Math.sin(way) * Math.sin(away) * Math.cos(lat),
    Math.cos(away) - Math.sin(lat) * sin,
  );
  return [Math.asin(sin) / deg, from.longitude + turn / deg];
}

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

describe("a crest close under a low line of sight", () => {
  it("is met itself, rather than the ground hidden behind it", () => {
    /* One row of the survey stands 300 m over level ground, and the craft looks along just above it. */
    const row = (i: number) => Math.floor(i / SIZE);
    const { meets, seen, camera } = sceneOf({
      ...shallow,
      driftBearingDeg: 0,
      altitudeAsl: 1_500,
      aglMeters: 700,
      siteElevation: 800,
      siteHeights: Array.from({ length: SIZE * SIZE }, (_, i) =>
        row(i) === SIZE / 2 + 2 ? 1_100 : 800,
      ),
    });
    const hidden: number[] = [];
    let met = 0;
    for (let y = -0.99; y <= 0.99; y += 0.005) {
      const hit = meets(camera.ray(0, y));
      if (!hit) continue;
      met++;
      if (!seen(hit)) hidden.push(y);
    }
    expect(met).toBeGreaterThan(100);
    expect(hidden).toEqual([]);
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
    const inputs = placed({
      siteHeightsLatitude: value("°", 59.5),
      siteHeightsLongitude: value("°", -179.5),
    });
    const [latitude, longitude] = placeAt(
      { latitude: 60, longitude: 179.5 },
      inputs?.siteHeightsEastMeters ?? 0,
      inputs?.siteHeightsNorthMeters ?? 0,
      MUN,
    );
    expect(latitude).toBeCloseTo(59.5, 6);
    expect(longitude).toBeCloseTo(180.5, 6);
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

  it("is measured from the site along the great circle to it, the short way round", () => {
    for (const [inputs, longitude] of [
      [placed(10, 11), 10],
      [placed(179.5, -179.5), 179.5],
    ] as const) {
      expect(inputs?.viewHeights).toEqual([1, 2, 3, 4]);
      expect(inputs?.viewHeightsExtentMeters).toBe(500);
      const [latitude, there] = placeAt(
        { latitude: 60, longitude },
        inputs?.viewHeightsEastMeters ?? 0,
        inputs?.viewHeightsNorthMeters ?? 0,
        MUN,
      );
      expect(latitude).toBeCloseTo(60.5, 6);
      expect(there - longitude).toBeCloseTo(1, 6);
    }
  });

  it("is not drawn where the mod does not say", () => {
    const unplaced = readings(10, 11);
    if (unplaced.landing) unplaced.landing.viewHeightsLatitude = null;
    const inputs = touchdownInputsOf(unplaced, () => null);
    expect(inputs?.viewHeights).toBeUndefined();
  });
});

describe("the craft over its own ground", () => {
  const OUT = 30_000;
  /** Heights that say where on the body they are, and change slowly enough to read between points. */
  const heightAt = (latitude: number, longitude: number) => {
    const deg = Math.PI / 180;
    const across = Math.cos(latitude * deg);
    return (
      5_000 +
      4_000 * across * Math.sin(longitude * deg) +
      3_000 * across * Math.cos(longitude * deg) +
      2_000 * Math.sin(latitude * deg)
    );
  };

  const SITES = [0, 60, -60, 80, -80].flatMap((latitude) =>
    [20, 179.9].map((longitude) => ({ latitude, longitude })),
  );
  const WAYS = [0, 45, 90, 135, 180, 225, 270, 315];

  /** What the plots draw from with the craft `OUT` metres from the site on a bearing from it, and where that is. */
  function seenFrom(site: (typeof SITES)[number], way: number) {
    const turn = (way * Math.PI) / 180;
    const [latitude, longitude] = placeAt(
      site,
      OUT * Math.sin(turn),
      OUT * Math.cos(turn),
      MUN,
    );
    const craft = {
      latitude,
      longitude: longitude > 180 ? longitude - 360 : longitude,
    };
    const extent = 80_000;
    const cell = extent / SIZE;
    const heights = Array.from({ length: SIZE * SIZE }, (_, i) => {
      const east = -extent / 2 + ((i % SIZE) + 0.5) * cell;
      const north = extent / 2 - (Math.floor(i / SIZE) + 0.5) * cell;
      const [la, lo] = placeAt(site, east, north, MUN);
      return value("m", heightAt(la, lo));
    });
    const inputs = touchdownInputsOf(
      {
        flight: {
          latitude: value("°", craft.latitude),
          longitude: value("°", craft.longitude),
          altitudeAsl: value("m", 20_000),
          altitudeTerrain: value("m", 12_000),
        },
        body: { radius: MUN },
        landing: {
          predictedLatitude: value("°", site.latitude),
          predictedLongitude: value("°", site.longitude),
          siteHeights: heights,
          siteHeightsSize: value("count", SIZE),
          siteHeightsExtentMeters: value("m", extent),
        },
      } as TouchdownReadings,
      () => null,
    );
    if (!inputs) throw new Error("expected inputs");
    return { craft, inputs, scene: sceneOf(inputs) };
  }

  it.each(SITES)("at $latitude, $longitude", (site) => {
    for (const way of WAYS) {
      const { craft, scene } = seenFrom(site, way);
      const [east, north] = scene.eye;
      const [latitude, longitude] = placeAt(site, east, north, MUN);
      expect(
        greatCircle(latitude, longitude, craft.latitude, craft.longitude, MUN)
          .distanceMeters,
      ).toBeLessThan(1);
      expect(scene.field.elevationAt(east, north)).toBeCloseTo(
        heightAt(craft.latitude, craft.longitude),
        -1,
      );
    }
  });

  it("puts a crash at the site on the site, by its bearing from the craft", () => {
    for (const site of SITES) {
      const { craft, inputs, scene } = seenFrom(site, 90);
      const crash = greatCircle(
        craft.latitude,
        craft.longitude,
        site.latitude,
        site.longitude,
        MUN,
      );
      const [east, north] = awayFrom(scene.eye, crash, northTurnOf(inputs));
      expect(Math.hypot(east, north)).toBeLessThan(1);
    }
  });

  it("turns nothing near the equator, and keeps the heading the craft flies", () => {
    const level = seenFrom({ latitude: 0, longitude: 20 }, 90).inputs;
    expect(Math.abs(northTurnOf(level))).toBeLessThan(0.01);
    const high = seenFrom({ latitude: 60, longitude: 20 }, 90);
    expect(Math.abs(northTurnOf(high.inputs))).toBeGreaterThan(5);
    expect(high.inputs.driftBearingDeg).toBeCloseTo(
      greatCircle(high.craft.latitude, high.craft.longitude, 60, 20, MUN)
        .bearingDeg,
      6,
    );
  });
});

describe("east and north of a place", () => {
  it("is the way back from where the mod puts a point", () => {
    for (const latitude of [0, 60, -60, 80, -80]) {
      for (const radius of [60_000, 200_000, 600_000]) {
        const site = { latitude, longitude: 179.9 };
        for (const [east, north] of [
          [30_000, 0],
          [-30_000, 0],
          [0, 30_000],
          [21_000, -12_000],
          [0, 0],
        ]) {
          const [la, lo] = placeAt(site, east, north, radius);
          const there = { latitude: la, longitude: lo > 180 ? lo - 360 : lo };
          const back = offsetTo(site, there, radius);
          expect(back.east).toBeCloseTo(east, 2);
          expect(back.north).toBeCloseTo(north, 2);
          if (east === 0 && north === 0) continue;
          const course = (courseAtSite(there, site) * Math.PI) / 180;
          const away = Math.hypot(east, north);
          expect(-away * Math.sin(course)).toBeCloseTo(east, 2);
          expect(-away * Math.cos(course)).toBeCloseTo(north, 2);
        }
      }
    }
  });
});
