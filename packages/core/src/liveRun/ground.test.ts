import { describe, expect, it } from "vitest";
import type { TerrainSource } from "../planning/planningRun";
import {
  GROUND_CELL,
  groundAlong,
  groundAt,
  heldGround,
  type TrackSample,
  trackOf,
} from "./ground";

const DEG = Math.PI / 180;
const RADIUS = 850_000;

/** A sample of a craft at `latitude` and `longitude` in degrees about a body that has not turned, moving at `velocity`. */
const sampleAt = (
  t: number,
  latitude: number,
  longitude: number,
  velocity: [number, number, number],
  turned = 0,
): TrackSample => ({
  t,
  body: "Kerbin",
  state: {
    position: [
      RADIUS * Math.cos(latitude * DEG) * Math.cos((longitude + turned) * DEG),
      RADIUS * Math.cos(latitude * DEG) * Math.sin((longitude + turned) * DEG),
      RADIUS * Math.sin(latitude * DEG),
    ],
    velocity,
  },
  flight: { longitude },
});

/** Metres a second that carry a craft at `RADIUS` through `degrees` in `seconds`. */
const speedFor = (degrees: number, seconds: number) =>
  (RADIUS * degrees * DEG) / seconds;

describe("the track of a run over the ground", () => {
  it("crosses the 180 degree line where the craft does", () => {
    const speed = speedFor(2, 20);
    /* Eastward along the equator from 179 east to 179 west. At 179 degrees east is along -Y, near enough. */
    const track = trackOf([
      sampleAt(0, 0, 179, [
        -speed * Math.sin(179 * DEG),
        speed * Math.cos(179 * DEG),
        0,
      ]),
      sampleAt(20, 0, -179, [
        -speed * Math.sin(181 * DEG),
        speed * Math.cos(181 * DEG),
        0,
      ]),
    ]);
    expect(track).toHaveLength(21);
    const middle = track[10];
    expect(Math.abs(middle.longitude ?? 0)).toBeGreaterThan(179.99);
    expect(middle.latitude).toBeCloseTo(0, 6);
    /* Every place lies within a degree of the line, where the longitudes drawn straight between the two samples pass through zero. */
    for (const place of track)
      expect(Math.abs(place.longitude ?? 0)).toBeGreaterThanOrEqual(178.99);
  });

  it("passes over the pole where the craft does", () => {
    const speed = speedFor(2, 20);
    /* Over the north pole from 89 north on the prime meridian to 89 north on the far side. */
    const track = trackOf([
      sampleAt(0, 89, 0, [
        -speed * Math.sin(89 * DEG),
        0,
        speed * Math.cos(89 * DEG),
      ]),
      sampleAt(20, 89, 180, [
        -speed * Math.sin(89 * DEG),
        0,
        -speed * Math.cos(89 * DEG),
      ]),
    ]);
    expect(track[10].latitude).toBeGreaterThan(89.99);
    expect(track[5].latitude).toBeCloseTo(89.5, 1);
    expect(track[5].longitude).toBeCloseTo(0, 3);
    expect(Math.abs(track[15].longitude ?? 0)).toBeCloseTo(180, 3);
  });

  it("turns the ground under the craft as the body turns", () => {
    /* A craft that stays where it is while the body turns ten degrees east under it passes ten degrees of ground westward. */
    const track = trackOf([
      sampleAt(0, 0, 40, [0, 0, 0]),
      sampleAt(10, 0, 30, [0, 0, 0], 10),
    ]);
    expect(track[5].longitude).toBeCloseTo(35, 1);
  });

  it("gives no more places than the game answers in one call, however long the run", () => {
    const track = trackOf([
      sampleAt(0, 0, 0, [0, 0, 0]),
      sampleAt(5_000, 0, 0, [0, 0, 0]),
    ]);
    expect(track).toHaveLength(256);
    expect(track.at(-1)?.t).toBe(5_000);
  });

  it("gives no place between two samples about different bodies", () => {
    const track = trackOf([
      sampleAt(0, 0, 0, [0, 0, 0]),
      { ...sampleAt(4, 0, 0, [0, 0, 0]), body: "Mun" },
    ]);
    expect(track.map((place) => place.body)).toEqual([
      "Kerbin",
      undefined,
      undefined,
      undefined,
      "Mun",
    ]);
  });
});

/** A terrain source whose ground is a hundred times the latitude, counting the places it is asked for. */
function countingTerrain() {
  const asked: { latitude: number; longitude: number }[][] = [];
  const source: TerrainSource = {
    label: "terrain",
    heights: async (_body, points) => {
      asked.push([...points]);
      return points.map((p) => p.latitude * 100);
    },
  };
  return { asked, source };
}

describe("the ground held once asked", () => {
  it("asks the game only for ground it does not hold", async () => {
    const { asked, source } = countingTerrain();
    const ground = heldGround();
    const places = [
      { latitude: 10, longitude: 20 },
      { latitude: 10, longitude: 20 + GROUND_CELL / 4 },
      { latitude: 11, longitude: 20 },
    ];
    expect(await ground(source, "Kerbin", places)).toEqual([1000, 1000, 1100]);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toHaveLength(2);

    await ground(source, "Kerbin", places);
    expect(asked).toHaveLength(1);

    await ground(source, "Kerbin", [
      ...places,
      { latitude: 12, longitude: 20 },
    ]);
    expect(asked).toHaveLength(2);
    expect(asked[1]).toEqual([{ latitude: 12, longitude: 20 }]);

    await ground(source, "Mun", places);
    expect(asked).toHaveLength(3);
  });

  it("fills a call it has to make with the ground near by, and makes none for that alone", async () => {
    const { asked, source } = countingTerrain();
    const ground = heldGround();
    const near = [
      { latitude: 0, longitude: 1 },
      { latitude: 0, longitude: 2 },
    ];
    await ground(source, "Kerbin", [{ latitude: 0, longitude: 0 }], near);
    expect(asked[0]).toHaveLength(3);

    expect(
      await ground(source, "Kerbin", [{ latitude: 0, longitude: 2 }]),
    ).toEqual([0]);
    await ground(
      source,
      "Kerbin",
      [{ latitude: 0, longitude: 0 }],
      [{ latitude: 0, longitude: 3 }],
    );
    expect(asked).toHaveLength(1);
  });

  it("holds the two sides of the 180 degree line as one place", async () => {
    const { asked, source } = countingTerrain();
    const ground = heldGround();
    await ground(source, "Kerbin", [{ latitude: 0, longitude: 180 }]);
    await ground(source, "Kerbin", [{ latitude: 0, longitude: -180 }]);
    expect(asked).toHaveLength(1);
  });

  it("lets go of the ground least lately read past its bound", async () => {
    const { asked, source } = countingTerrain();
    const ground = heldGround(2);
    const at = (latitude: number) => [{ latitude, longitude: 0 }];
    await ground(source, "Kerbin", at(1));
    await ground(source, "Kerbin", at(2));
    await ground(source, "Kerbin", at(1));
    await ground(source, "Kerbin", at(3));
    await ground(source, "Kerbin", at(1));
    expect(asked).toHaveLength(3);
    await ground(source, "Kerbin", at(2));
    expect(asked).toHaveLength(4);
  });

  it("stops waiting on a game that answered late, and leaves one ask with it", async () => {
    const answers: (() => void)[] = [];
    const source: TerrainSource = {
      label: "terrain",
      heights: (_body, points) =>
        new Promise((resolve) => {
          answers.push(() => resolve(points.map(() => 7)));
        }),
    };
    const ground = heldGround(undefined, 20);
    const at = (latitude: number) => [{ latitude, longitude: 0 }];

    expect(await ground(source, "Kerbin", at(1))).toEqual([undefined]);
    expect(answers).toHaveLength(1);

    /* The first ask is still with the game, so these neither wait nor ask. */
    const before = performance.now();
    expect(await ground(source, "Kerbin", at(2))).toEqual([undefined]);
    expect(await ground(source, "Kerbin", at(3))).toEqual([undefined]);
    expect(performance.now() - before).toBeLessThan(15);
    expect(answers).toHaveLength(1);

    answers[0]();
    await Promise.resolve();
    await Promise.resolve();
    expect(await ground(source, "Kerbin", at(1))).toEqual([7]);

    /* It has answered, so the next ask is waited on again. */
    const asked = ground(source, "Kerbin", at(2));
    expect(answers).toHaveLength(2);
    answers[1]();
    expect(await asked).toEqual([7]);
  });

  it("keeps nothing of an ask the game did not answer", async () => {
    let answers = false;
    const source: TerrainSource = {
      label: "terrain",
      heights: async (_body, points) =>
        answers ? points.map(() => 5) : undefined,
    };
    const ground = heldGround();
    expect(
      await ground(source, "Kerbin", [{ latitude: 0, longitude: 0 }]),
    ).toEqual([undefined]);
    answers = true;
    expect(
      await ground(source, "Kerbin", [{ latitude: 0, longitude: 0 }]),
    ).toEqual([5]);
  });
});

describe("the ground under a run", () => {
  it("holds the ground between the places of its track, so a run over the same ground asks nothing", async () => {
    const { asked, source } = countingTerrain();
    const ground = heldGround();
    const speed = speedFor(2, 20);
    await groundAlong(
      [sampleAt(0, 0, 0, [0, 0, speed]), sampleAt(20, 2, 0, [0, 0, speed])],
      source,
      ground,
    );
    expect(asked).toHaveLength(1);
    /* Two degrees of track is eighty cells and one more for its far end. */
    expect(asked[0]).toHaveLength(81);

    /* The same ground passed half a second later, so its places fall between the first run's. */
    await groundAlong(
      [
        sampleAt(0.5, 0.05, 0, [0, 0, speed]),
        sampleAt(19.5, 1.95, 0, [0, 0, speed]),
      ],
      source,
      ground,
    );
    expect(asked).toHaveLength(1);
  });

  it("is read on the straight line between two places of the track", async () => {
    const { source } = countingTerrain();
    const speed = speedFor(2, 20);
    const under = await groundAlong(
      [sampleAt(0, 0, 0, [0, 0, speed]), sampleAt(20, 2, 0, [0, 0, speed])],
      source,
      heldGround(),
    );
    if (!under) throw new Error("no ground under the run");
    expect(under.t).toHaveLength(21);
    expect(groundAt(under, 0)).toBeCloseTo(0, 6);
    expect(groundAt(under, 20)).toBeCloseTo(200, 6);
    expect(groundAt(under, 10.5)).toBeGreaterThan(95);
    expect(groundAt(under, 10.5)).toBeLessThan(115);
    expect(groundAt(under, 20.5)).toBeUndefined();
    expect(groundAt(under, -1)).toBeUndefined();
  });

  it("is absent where the game gives no ground", async () => {
    const source: TerrainSource = {
      label: "terrain",
      heights: async () => undefined,
    };
    expect(
      await groundAlong(
        [sampleAt(0, 0, 0, [0, 0, 0]), sampleAt(5, 0, 0, [0, 0, 0])],
        source,
        heldGround(),
      ),
    ).toBeUndefined();
  });
});
