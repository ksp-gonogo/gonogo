import { describe, expect, it } from "vitest";
import {
  placesSent,
  placesToSend,
  samePlacesWritten,
  writtenPlaces,
} from "./writtenPlaces";

type Place = {
  ut: number;
  pos: number[];
  vel: number[];
  orientation?: number[] | null;
};

const table = (seed = 0): Record<string, Place[]> =>
  Object.fromEntries(
    ["Kerbin", "Mun", "Minmus"].map((name, b) => [
      name,
      Array.from({ length: 40 + b }, (_, i) => ({
        ut: 100 + i * 60,
        pos: [seed + i * 1.5, b * 7.25, -i / 3],
        vel: [i * 0.001, -b, 2200.125 + i],
        /* As the game answers: a turn for the bodies it turns, and none given for the rest. */
        ...(b === 0
          ? { orientation: [0, 0, Math.sin(i), Math.cos(i)] }
          : b === 1
            ? { orientation: null }
            : {}),
      })),
    ]),
  );

/** True when the two tables are found the same, by digest and by what is held behind it. */
const same = (a: object, b: object) =>
  writtenPlaces(a).digest === writtenPlaces(b).digest &&
  samePlacesWritten(writtenPlaces(a), writtenPlaces(b));

describe("the provider's places written to be compared", () => {
  it("answers one answer from what it wrote the first time", () => {
    const places = table();
    expect(writtenPlaces(places)).toBe(writtenPlaces(places));
  });

  it("finds a copy of the places the same, and holds no text of them", () => {
    const places = table();
    expect(same(places, structuredClone(places))).toBe(true);
    expect(writtenPlaces(places).text).toBeUndefined();
    expect(writtenPlaces(places).numbers).toHaveLength((40 + 41 + 42) * 12);
  });

  it("finds places that differ in any one number different", () => {
    const fields: ((p: Place) => void)[] = [
      (p) => {
        p.ut += 1e-9;
      },
      ...[0, 1, 2].map((axis) => (p: Place) => {
        p.pos[axis] += 1e-9;
      }),
      ...[0, 1, 2].map((axis) => (p: Place) => {
        p.vel[axis] += 1e-9;
      }),
    ];
    fields.push((p) => {
      if (p.orientation) p.orientation[3] += 1e-9;
      else p.ut += 1e-9;
    });
    for (const [f, change] of fields.entries()) {
      for (const [body, index] of [
        ["Kerbin", 0],
        ["Mun", 17],
        ["Minmus", 41],
      ] as const) {
        const moved = table();
        change(moved[body][index]);
        expect(same(table(), moved), `field ${f} of ${body}`).toBe(false);
      }
    }
  });

  it("finds places under other names, in another order or of another length different", () => {
    const places = table();
    const { Kerbin, Mun, Minmus } = places;
    expect(same(places, { Kerbin, Mun, Ike: Minmus })).toBe(false);
    expect(same(places, { Mun, Kerbin, Minmus })).toBe(false);
    expect(same(places, { Kerbin, Mun, Minmus: Minmus.slice(0, -1) })).toBe(
      false,
    );
    /* The same numbers shared out between the bodies another way. */
    expect(
      same(
        { a: Kerbin.slice(0, 10), b: Kerbin.slice(10) },
        { a: Kerbin.slice(0, 11), b: Kerbin.slice(11) },
      ),
    ).toBe(false);
  });

  it("tells a turn from none given, and none given from none said", () => {
    const turned = (orientation: Place["orientation"] | "absent") => {
      const places = table();
      const { orientation: _had, ...bare } = places.Mun[3];
      places.Mun[3] =
        orientation === "absent" ? bare : { ...bare, orientation };
      return places;
    };
    const kinds = [
      turned("absent"),
      turned(null),
      turned([0, 0, 0, 0]),
      turned([0, 0, 0, 1]),
    ];
    for (const [i, a] of kinds.entries())
      for (const [j, b] of kinds.entries())
        expect(same(a, structuredClone(b)), `${i} and ${j}`).toBe(i === j);
    for (const places of kinds)
      expect(writtenPlaces(places).text).toBeUndefined();
  });

  it("writes places of another shape whole, and still tells them apart", () => {
    const places = table();
    const extra = (note: string) => ({
      ...places,
      Kerbin: places.Kerbin.map((p, i) => (i === 5 ? { ...p, note } : p)),
    });
    expect(writtenPlaces(extra("a")).text).toBeDefined();
    expect(same(extra("a"), extra("a"))).toBe(true);
    expect(same(extra("a"), extra("b"))).toBe(false);
    expect(same(extra("a"), places)).toBe(false);
  });

  it("reads back from what a message carries the places it was given, to the bit", () => {
    const places = table();
    places.Kerbin[1].pos[0] = -0;
    places.Kerbin[2].vel[1] = Number.NaN;
    places.Mun[0].ut = 0.1 + 0.2;
    places.Minmus[4].pos[2] = Number.MAX_VALUE;
    const sent = structuredClone(placesToSend(places));
    expect("numbers" in sent).toBe(true);
    const read = placesSent<typeof places>(sent);
    expect(read).toStrictEqual(places);
    expect(Object.keys(read)).toEqual(Object.keys(places));
    expect(Object.is(read.Kerbin[1].pos[0], -0)).toBe(true);
    /* A place says its turn, says none was given, or says nothing of it, and is read back saying the same. */
    expect(Object.keys(read.Kerbin[0])).toEqual([
      "ut",
      "pos",
      "vel",
      "orientation",
    ]);
    expect(read.Mun[0].orientation).toBeNull();
    expect("orientation" in read.Minmus[0]).toBe(false);
  });

  it("carries places of another shape as they are", () => {
    const odd = {
      Kerbin: [{ ut: 1, pos: [1, 2, 3], vel: [0, 0, 0], note: 1 }],
    };
    expect(placesSent(structuredClone(placesToSend(odd)))).toStrictEqual(odd);
    expect(placesSent(placesToSend({}))).toStrictEqual({});
  });
});
