/**
 * The game's own biome lookup, ported so a prediction names the same biome the
 * game would at a latitude and longitude: `CBAttributeMapSO.GetAtt` over
 * `MapSO.ConstructBilinearCoords` and the game's pixel-colour lookup, from KSP 1.12.5. It reads
 * the map the mod publishes, never a resampled copy, so a lookup here equals
 * the game's for every point.
 */

import type { BiomeCoverage } from "@ksp-gonogo/sitrep-sdk";

const f32 = Math.fround;
const BYTE_TO_FLOAT = f32(1 / 255);
/** Unity's Vector4 and Color equality: squared distance under this. */
const UNITY_EQUAL_SQR = f32(9.99999944e-11);
const TWO_PI = 2 * Math.PI;

/** One biome of a body's map, as the game holds it: its name and the colour that paints it. */
export interface BiomeMapAttribute {
  name: string;
  /** The attribute's `mapColor`, red, green, blue and alpha as the game's float32 values. */
  color: readonly [number, number, number, number];
}

/** A body's biome map decoded from the published form. */
export interface BiomeMap {
  width: number;
  height: number;
  /** Bytes per pixel in the game's data: 3 for an RGB map, where alpha reads as 1. */
  bytesPerPixel: number;
  exactSearch: boolean;
  /** The game's `nonExactThreshold`: -1 accepts the nearest colour at any distance. */
  nonExactThreshold: number;
  /** The game's `neighborColorThresh`. */
  neighborColorThresh: number;
  /** The biomes in the map's own order; the first is the one an unmatched colour falls to. */
  attributes: readonly BiomeMapAttribute[];
  /** Four bytes (red, green, blue, alpha) for each distinct pixel colour. */
  palette: Uint8Array;
  /** Palette indices, row by row from the data's first row, `width * height` of them. */
  pixels: Uint8Array | Uint16Array;
}

type Colour = [number, number, number, number];

function pixelColour(map: BiomeMap, x: number, y: number): Colour {
  const p = map.pixels[y * map.width + x] * 4;
  const r = f32(BYTE_TO_FLOAT * map.palette[p]);
  const g = f32(BYTE_TO_FLOAT * map.palette[p + 1]);
  const b = f32(BYTE_TO_FLOAT * map.palette[p + 2]);
  if (map.bytesPerPixel === 3 || map.bytesPerPixel === 1) return [r, g, b, 1];
  return [r, g, b, f32(BYTE_TO_FLOAT * map.palette[p + 3])];
}

function rgbSqrMag(a: Colour, b: readonly number[]): number {
  let d = f32(a[0] - b[0]);
  const rr = f32(d * d);
  d = f32(a[1] - b[1]);
  const rg = f32(rr + f32(d * d));
  d = f32(a[2] - b[2]);
  return f32(rg + f32(d * d));
}

function rgbaSqrMag(a: Colour, b: Colour): number {
  const dr = f32(a[0] - b[0]);
  const dg = f32(a[1] - b[1]);
  const db = f32(a[2] - b[2]);
  const da = f32(a[3] - b[3]);
  return f32(
    f32(f32(f32(dr * dr) + f32(dg * dg)) + f32(db * db)) + f32(da * da),
  );
}

function lerpColour(a: Colour, b: Colour, t: number): Colour {
  const c = Math.min(1, Math.max(0, t));
  return [
    f32(a[0] + f32(f32(b[0] - a[0]) * c)),
    f32(a[1] + f32(f32(b[1] - a[1]) * c)),
    f32(a[2] + f32(f32(b[2] - a[2]) * c)),
    f32(a[3] + f32(f32(b[3] - a[3]) * c)),
  ];
}

/**
 * The index in `map.attributes` of the biome at a latitude and longitude in
 * degrees, which is what the game's `GetAtt` returns for the same point in
 * radians. Convert by `degrees * Math.PI / 180`, as the game's own callers do.
 */
export function biomeIndexAt(
  map: BiomeMap,
  latDegrees: number,
  lonDegrees: number,
): number {
  const lat = (latDegrees * Math.PI) / 180;
  let lon = (lonDegrees * Math.PI) / 180;
  lon -= Math.PI / 2;
  if (lon < 0) lon += TWO_PI;
  lon %= TWO_PI;
  const yy = lat * (1 / Math.PI) + 0.5;
  const xx = 1 - lon * (1 / TWO_PI);

  const { width, height } = map;
  const x = Math.abs(xx - Math.floor(xx));
  const y = Math.abs(yy - Math.floor(yy));
  const cx = x * width;
  const minX = Math.floor(cx);
  let maxX = Math.ceil(cx);
  const midX = f32(cx - minX);
  if (maxX === width) maxX = 0;
  const cy = y * height;
  const minY = Math.floor(cy);
  let maxY = Math.ceil(cy);
  const midY = f32(cy - minY);
  if (maxY === height) maxY = 0;

  const near: Colour[] = [
    pixelColour(map, minX, minY),
    pixelColour(map, maxX, minY),
    pixelColour(map, minX, maxY),
    pixelColour(map, maxX, maxY),
  ];
  const { attributes } = map;
  const notNear = new Array<boolean>(attributes.length).fill(true);
  let noneNear = true;
  for (let i = attributes.length - 1; i >= 0; i--) {
    const c = attributes[i].color;
    for (const corner of near) {
      if (rgbSqrMag(corner, c) < map.neighborColorThresh) {
        notNear[i] = false;
        noneNear = false;
        break;
      }
    }
  }

  const lerped = lerpColour(
    lerpColour(near[0], near[1], midX),
    lerpColour(near[2], near[3], midX),
    midY,
  );
  let pixel = lerped;
  if (noneNear) {
    /* With no attribute near a corner the game clears every flag, so all of them compete for the blend. */
    notNear.fill(false);
  } else {
    /* The game's loop stops at index 2, so the fourth corner never wins. */
    pixel = near[0];
    let best = Number.MAX_VALUE;
    for (let i = 0; i < 3; i++) {
      const d = rgbaSqrMag(near[i], lerped);
      if (!(d < best)) continue;
      best = d;
      pixel = near[i];
    }
  }

  let result = 0;
  if (map.exactSearch) {
    for (let i = 0; i < attributes.length; i++) {
      if (notNear[i]) continue;
      if (rgbaSqrMag(pixel, attributes[i].color as Colour) < UNITY_EQUAL_SQR) {
        result = i;
        break;
      }
    }
    return result;
  }
  let best = Number.MAX_VALUE;
  for (let i = 0; i < attributes.length; i++) {
    if (notNear[i]) continue;
    const d = rgbSqrMag(pixel, attributes[i].color);
    if (!(d < best)) continue;
    if (map.nonExactThreshold !== -1 && !(d < map.nonExactThreshold)) continue;
    result = i;
    best = d;
  }
  return result;
}

/** The name of the biome at a latitude and longitude in degrees, by the game's own lookup. */
export function biomeAt(
  map: BiomeMap,
  latDegrees: number,
  lonDegrees: number,
): string {
  return map.attributes[biomeIndexAt(map, latDegrees, lonDegrees)].name;
}

function isBiomeMapHeader(v: unknown): v is BiomeMapHeader {
  if (typeof v !== "object" || v === null) return false;
  const numbers = [
    "width",
    "height",
    "bytesPerPixel",
    "nonExactThreshold",
    "neighborColorThresh",
    "paletteLength",
    "runCount",
  ];
  return (
    "body" in v &&
    typeof v.body === "string" &&
    "contentHash" in v &&
    typeof v.contentHash === "string" &&
    "exactSearch" in v &&
    typeof v.exactSearch === "boolean" &&
    "attributes" in v &&
    Array.isArray(v.attributes) &&
    numbers.every((k) => k in v && typeof Reflect.get(v, k) === "number")
  );
}

/** What the header segment of a published map holds, besides the pixels. */
interface BiomeMapHeader {
  body: string;
  width: number;
  height: number;
  bytesPerPixel: number;
  exactSearch: boolean;
  nonExactThreshold: number;
  neighborColorThresh: number;
  paletteLength: number;
  runCount: number;
  attributes: { name: string; color: number[] }[];
  contentHash: string;
}

/** A published map with the hash that names it, so a caller holding one already can keep it. */
export interface PublishedBiomeMap extends BiomeMap {
  contentHash: string;
}

function readVarint(bytes: Uint8Array, at: number): [number, number] {
  let value = 0;
  let shift = 0;
  let i = at;
  for (;;) {
    const b = bytes[i++];
    if (b === undefined) throw new Error("biome map runs end mid-number");
    value += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return [value, i];
    shift += 7;
  }
}

/**
 * The map a body's `bodies.biomes.<body>` Topic carries, decoded from its three
 * segments (header, palette, runs). `null` for no segments, which is the mod
 * saying the game has no readable biome map for the body, and for segments
 * that do not hold a whole map: a map that cannot be read is not known, never
 * filled in.
 */
export function decodeBiomeMap(
  segments: readonly Uint8Array[] | undefined,
): PublishedBiomeMap | null {
  if (!segments || segments.length < 3) return null;
  try {
    const header: unknown = JSON.parse(new TextDecoder().decode(segments[0]));
    if (!isBiomeMapHeader(header)) return null;
    const palette = segments[1];
    const runs = segments[2];
    const { width, height } = header;
    if (
      !(width > 0) ||
      !(height > 0) ||
      palette.byteLength !== header.paletteLength * 4
    ) {
      return null;
    }
    const pixels =
      header.paletteLength > 256
        ? new Uint16Array(width * height)
        : new Uint8Array(width * height);
    let at = 0;
    for (let y = 0; y < height; y++) {
      let x = 0;
      while (x < width) {
        let index: number;
        let run: number;
        [index, at] = readVarint(runs, at);
        [run, at] = readVarint(runs, at);
        if (index >= header.paletteLength || run <= 0 || x + run > width) {
          return null;
        }
        pixels.fill(index, y * width + x, y * width + x + run);
        x += run;
      }
    }
    if (at !== runs.byteLength) return null;
    return {
      width,
      height,
      bytesPerPixel: header.bytesPerPixel,
      exactSearch: header.exactSearch,
      nonExactThreshold: f32(header.nonExactThreshold),
      neighborColorThresh: f32(header.neighborColorThresh),
      attributes: header.attributes.map((a) => ({
        name: a.name,
        color: [
          f32(a.color[0]),
          f32(a.color[1]),
          f32(a.color[2]),
          f32(a.color[3]),
        ] as const,
      })),
      palette: Uint8Array.from(palette),
      pixels,
      contentHash: header.contentHash,
    };
  } catch {
    return null;
  }
}

/** Whether the biome is known at a latitude and longitude in degrees, by the cell of the coverage it falls in. */
export function biomeKnownAt(
  coverage: BiomeCoverage,
  latDegrees: number,
  lonDegrees: number,
): boolean {
  const lon = ((((lonDegrees + 180) % 360) + 360) % 360) / 360;
  const column = Math.min(
    coverage.width - 1,
    Math.max(0, Math.floor(lon * coverage.width)),
  );
  const row = Math.min(
    coverage.height - 1,
    Math.max(0, Math.floor(((90 - latDegrees) / 180) * coverage.height)),
  );
  return coverage.cells[row * coverage.width + column] !== 0;
}
