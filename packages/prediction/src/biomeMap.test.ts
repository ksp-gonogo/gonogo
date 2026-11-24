import { describe, expect, it } from "vitest";
import {
  type BiomeMap,
  biomeAt,
  biomeIndexAt,
  biomeKnownAt,
  decodeBiomeMap,
} from "./biomeMap";

const RED = [255, 0, 0, 255] as const;
const BLUE = [0, 0, 255, 255] as const;
const GREY = [128, 128, 128, 255] as const;

const attribute = (name: string, color: readonly [number, number, number]) => ({
  name,
  color: [color[0], color[1], color[2], 1] as const,
});

/** A map from rows of palette indices, with the game's stock settings unless overridden. */
function mapOf(
  rows: number[][],
  palette: readonly (readonly number[])[],
  attributes: BiomeMap["attributes"],
  over: Partial<BiomeMap> = {},
): BiomeMap {
  return {
    width: rows[0].length,
    height: rows.length,
    bytesPerPixel: 3,
    exactSearch: false,
    nonExactThreshold: -1,
    neighborColorThresh: 1 / 128,
    attributes,
    palette: Uint8Array.from(palette.flat()),
    pixels: Uint8Array.from(rows.flat()),
    ...over,
  };
}

const ATTRIBUTES = [
  attribute("Water", [0, 0, 0]),
  attribute("A", [1, 0, 0]),
  attribute("B", [0, 0, 1]),
];

describe("the game's biome lookup, ported", () => {
  /* Four columns, two rows: columns 0 and 1 are red, 2 and 3 blue. Longitude 45 degrees reads x = 0.125 and latitude 0 reads y = 0.5. */
  const halves = mapOf(
    [
      [0, 0, 1, 1],
      [0, 0, 1, 1],
    ],
    [RED, BLUE],
    ATTRIBUTES,
  );

  it("reads the colour under a point well inside a region", () => {
    expect(biomeAt(halves, 0, 45)).toBe("A");
    expect(biomeAt(halves, 0, -135)).toBe("B");
  });

  it("takes the first corner on a tie where a point is halfway between two regions", () => {
    /* Longitude -45 degrees reads x = 0.375: the corners are red, blue, red, blue and the blend is equally far from both. */
    expect(biomeAt(halves, 0, -45)).toBe("A");
  });

  it("never lets the fourth corner win, as the game's loop stops at the third", () => {
    /* Three red corners and one blue: the blend sits near blue, so the nearest corner is the fourth, which the game skips. Latitude -9 and longitude -72 read x = y = 0.45. */
    const corner = mapOf(
      [
        [0, 0],
        [0, 1],
      ],
      [RED, BLUE],
      ATTRIBUTES,
    );
    expect(biomeAt(corner, -9, -72)).toBe("A");
  });

  it("wraps a longitude of a full turn to the same biome", () => {
    expect(biomeAt(halves, 0, 45 + 360)).toBe(biomeAt(halves, 0, 45));
    expect(biomeAt(halves, 0, 45 - 360)).toBe(biomeAt(halves, 0, 45));
  });

  it("takes the blend where no attribute colour is near any corner, then the nearest attribute", () => {
    const grey = mapOf(
      [
        [0, 0],
        [0, 0],
      ],
      [GREY],
      [attribute("Black", [0, 0, 0]), attribute("White", [1, 1, 1])],
    );
    /* Grey 128 is a hair nearer white than black. */
    expect(biomeIndexAt(grey, 10, 10)).toBe(1);
  });

  it("falls to the first attribute when the nearest is beyond the non-exact threshold", () => {
    const grey = mapOf(
      [
        [0, 0],
        [0, 0],
      ],
      [GREY],
      [attribute("Black", [0, 0, 0]), attribute("White", [1, 1, 1])],
      { nonExactThreshold: 0.5 },
    );
    expect(biomeIndexAt(grey, 10, 10)).toBe(0);
  });

  it("matches exactly in exact search, and falls to the first attribute for a colour no attribute has", () => {
    const exact = { exactSearch: true };
    expect(
      biomeAt(
        mapOf(
          [
            [0, 0, 1, 1],
            [0, 0, 1, 1],
          ],
          [RED, BLUE],
          ATTRIBUTES,
          exact,
        ),
        0,
        -135,
      ),
    ).toBe("B");
    const grey = mapOf(
      [
        [0, 0],
        [0, 0],
      ],
      [GREY],
      ATTRIBUTES,
      exact,
    );
    expect(biomeAt(grey, 10, 10)).toBe("Water");
  });
});

/** A published map as the mod writes it: a JSON header, the palette, then each row as varint pairs of palette index and run. */
function publish(rows: number[][], palette: readonly (readonly number[])[]) {
  const runs: number[] = [];
  const varint = (n: number) => {
    let v = n;
    while (v >= 0x80) {
      runs.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    runs.push(v);
  };
  let runCount = 0;
  for (const row of rows) {
    let x = 0;
    while (x < row.length) {
      let end = x;
      while (end < row.length && row[end] === row[x]) end++;
      varint(row[x]);
      varint(end - x);
      runCount++;
      x = end;
    }
  }
  const header = {
    body: "Kerbin",
    width: rows[0].length,
    height: rows.length,
    bytesPerPixel: 3,
    exactSearch: false,
    nonExactThreshold: -1,
    neighborColorThresh: 0.0078125,
    paletteLength: palette.length,
    runCount,
    attributes: [
      { name: "Water", color: [0, 0, 0, 1] },
      { name: "A", color: [1, 0, 0, 1] },
    ],
    contentHash: "abc",
  };
  return [
    new TextEncoder().encode(JSON.stringify(header)),
    Uint8Array.from(palette.flat()),
    Uint8Array.from(runs),
  ];
}

describe("a published biome map, decoded", () => {
  const rows = [
    [0, 0, 1, 1, 1],
    [1, 1, 1, 1, 0],
  ];

  it("gives back the pixels, the palette, the settings and the hash that went in", () => {
    const map = decodeBiomeMap(publish(rows, [RED, BLUE]));
    expect(map?.width).toBe(5);
    expect(map?.height).toBe(2);
    expect(Array.from(map?.pixels ?? [])).toEqual(rows.flat());
    expect(Array.from(map?.palette ?? [])).toEqual([...RED, ...BLUE]);
    expect(map?.neighborColorThresh).toBe(0.0078125);
    expect(map?.contentHash).toBe("abc");
    expect(map?.attributes.map((a) => a.name)).toEqual(["Water", "A"]);
  });

  it("rounds each colour to the float the game holds", () => {
    const segments = publish(rows, [RED, BLUE]);
    const header = JSON.parse(new TextDecoder().decode(segments[0]));
    header.attributes[1].color = [0.7333333, 0, 0, 1];
    segments[0] = new TextEncoder().encode(JSON.stringify(header));
    expect(decodeBiomeMap(segments)?.attributes[1].color[0]).toBe(
      Math.fround(0.7333333),
    );
  });

  it("is not known when the mod sent no segments or an incomplete map", () => {
    expect(decodeBiomeMap([])).toBeNull();
    expect(decodeBiomeMap(undefined)).toBeNull();
    const segments = publish(rows, [RED, BLUE]);
    expect(decodeBiomeMap([segments[0], segments[1]])).toBeNull();
    expect(
      decodeBiomeMap([segments[0], segments[1], segments[2].slice(0, -1)]),
    ).toBeNull();
    expect(
      decodeBiomeMap([segments[0], segments[1].slice(0, -1), segments[2]]),
    ).toBeNull();
    expect(
      decodeBiomeMap([
        segments[0],
        segments[1],
        Uint8Array.from([...segments[2], 0]),
      ]),
    ).toBeNull();
  });

  it("looks up the same biome as the map it was made from", () => {
    const decoded = decodeBiomeMap(publish(rows, [RED, BLUE])) as BiomeMap;
    const original = mapOf(rows, [RED, BLUE], decoded.attributes);
    for (let lat = -90; lat <= 90; lat += 7.5) {
      for (let lon = -180; lon <= 180; lon += 9) {
        expect(biomeIndexAt(decoded, lat, lon)).toBe(
          biomeIndexAt(original, lat, lon),
        );
      }
    }
  });
});

describe("where the operator knows the biome", () => {
  /* Four columns by two rows: only the north-west cell is known. */
  const coverage = {
    width: 4,
    height: 2,
    cells: Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0]),
  };

  it("takes the cell a latitude and longitude fall in, row 0 being the north and column 0 beginning at -180", () => {
    expect(biomeKnownAt(coverage, 45, -150)).toBe(true);
    expect(biomeKnownAt(coverage, 45, -80)).toBe(false);
    expect(biomeKnownAt(coverage, -45, -150)).toBe(false);
  });

  it("wraps a longitude and holds at the poles and the antimeridian", () => {
    expect(biomeKnownAt(coverage, 90, -180)).toBe(true);
    expect(biomeKnownAt(coverage, 45, 210)).toBe(true);
    expect(biomeKnownAt(coverage, -90, 180)).toBe(false);
  });
});
