import { otsu } from "./otsu";

/** The most a pixel may differ from its right and lower neighbours, summed over the channels, to count as flat colour. */
const FLAT_STEP = 3;

/** A colour whose every channel is at least this is ice or cloud, never sea. */
const PALE = 160;

/** The least share of the map that must be flat and of one colour for that colour to be taken for the sea. */
const LEAST_SEA = 0.03;

/** The saturation from which a sea has a hue of its own, which its shallows keep as they lighten. */
const COLOURED = 0.5;

/** How much a difference in brightness alone counts against a coloured sea, where a difference in hue counts 1. */
const SHOALING = 0.1;

/** The difference from the sea's colour, in 0 to 255 RGB, past which every colour is equally unlike it. */
const FARTHEST = 40;

/** The most unlike the sea a pixel is scored, just under the 1 that {@link otsu} leaves out of its groups. */
const UNLIKE = 0.999;

/** The difference within which a colour is always sea, so a body that is all sea is not split by its own grain. */
const GRAIN = 5;

/** Rows worked through between pauses. */
const ROWS_PER_STEP = 64;

type Rgb = [number, number, number];

/**
 * The colour of the sea in a body's RGBA texture pixels: the one that covers
 * the most ground flatly, since terrain is grained and a sea is not, leaving
 * out pale ice. `null` where no colour covers enough.
 */
function* seaColour(
  px: Uint8ClampedArray,
  cols: number,
  rows: number,
): Generator<void, Rgb | null, void> {
  // Colours in cells 8 levels wide: how many flat pixels each holds, and the sum of their channels.
  const side = 32;
  const count = new Uint32Array(side ** 3);
  const sums = new Float64Array(side ** 3 * 3);
  const step = (a: number, b: number) =>
    Math.abs(px[a] - px[b]) +
    Math.abs(px[a + 1] - px[b + 1]) +
    Math.abs(px[a + 2] - px[b + 2]);
  for (let y = 0; y < rows - 1; y++) {
    if (y % ROWS_PER_STEP === 0) yield;
    for (let x = 0; x < cols - 1; x++) {
      const at = (y * cols + x) * 4;
      const r = px[at];
      const g = px[at + 1];
      const b = px[at + 2];
      if (r >= PALE && g >= PALE && b >= PALE) continue;
      if (step(at, at + 4) + step(at, at + cols * 4) > FLAT_STEP) continue;
      const cell = ((r >> 3) * side + (g >> 3)) * side + (b >> 3);
      count[cell]++;
      sums[cell * 3] += r;
      sums[cell * 3 + 1] += g;
      sums[cell * 3 + 2] += b;
    }
  }
  yield;
  // A sea's colour can straddle cells, so each is weighed with the cells touching it.
  let most = 0;
  let sea: Rgb | null = null;
  for (let cell = 0; cell < count.length; cell++) {
    if (count[cell] === 0) continue;
    const r = Math.floor(cell / (side * side));
    const g = Math.floor(cell / side) % side;
    const b = cell % side;
    let n = 0;
    const sum: Rgb = [0, 0, 0];
    for (let i = Math.max(0, r - 1); i <= Math.min(side - 1, r + 1); i++) {
      for (let j = Math.max(0, g - 1); j <= Math.min(side - 1, g + 1); j++) {
        for (let k = Math.max(0, b - 1); k <= Math.min(side - 1, b + 1); k++) {
          const near = (i * side + j) * side + k;
          n += count[near];
          for (let c = 0; c < 3; c++) sum[c] += sums[near * 3 + c];
        }
      }
    }
    if (n <= most) continue;
    most = n;
    sea = [sum[0] / n, sum[1] / n, sum[2] / n];
  }
  return most < LEAST_SEA * cols * rows ? null : sea;
}

/**
 * How unlike the sea each pixel is, 0 to {@link UNLIKE}. The difference is split into the
 * part along the sea's own colour, which is brightness, and the part across it,
 * which is hue: a coloured sea is told from land by hue, so its shallows are
 * still sea, and a grey one, which has no hue to go by, by both alike.
 */
function* unlikeSea(
  px: Uint8ClampedArray,
  cols: number,
  rows: number,
  sea: Rgb,
): Generator<void, Float32Array, void> {
  const [r, g, b] = sea;
  const top = Math.max(r, g, b);
  const coloured = top > 0 && (top - Math.min(r, g, b)) / top >= COLOURED;
  const along = coloured ? SHOALING * SHOALING : 1;
  const length = Math.hypot(r, g, b) || 1;
  const out = new Float32Array(cols * rows);
  for (let i = 0; i < out.length; i++) {
    if (i % (cols * ROWS_PER_STEP) === 0) yield;
    const pr = px[i * 4];
    const pg = px[i * 4 + 1];
    const pb = px[i * 4 + 2];
    const onto = (pr * r + pg * g + pb * b) / length;
    const across = Math.max(0, pr * pr + pg * pg + pb * pb - onto * onto);
    const brighter = onto - length;
    out[i] = Math.min(
      UNLIKE,
      Math.sqrt(across + along * brighter * brighter) / FARTHEST,
    );
  }
  return out;
}

/**
 * How much of each cell of a `cols` by `rows` grid is land, 0 for open sea to 1
 * for dry ground, read from the RGBA texture pixels of a body with an ocean,
 * `scale` times finer each way. Ice counts as land. `null` where the texture
 * has no one flat colour large enough to be a sea.
 */
export function* landShareSteps(
  px: Uint8ClampedArray,
  cols: number,
  rows: number,
  scale: number,
): Generator<void, Float32Array | null, void> {
  const fineCols = cols * scale;
  const fineRows = rows * scale;
  const sea = yield* seaColour(px, fineCols, fineRows);
  if (!sea) return null;
  const unlike = yield* unlikeSea(px, fineCols, fineRows, sea);
  const shore = Math.max(GRAIN / FARTHEST, otsu(unlike));
  yield;
  const land = new Float32Array(cols * rows);
  const each = 1 / (scale * scale);
  for (let y = 0; y < fineRows; y++) {
    if (y % ROWS_PER_STEP === 0) yield;
    const row = Math.floor(y / scale) * cols;
    for (let x = 0; x < fineCols; x++) {
      if (unlike[y * fineCols + x] >= shore) {
        land[row + Math.floor(x / scale)] += each;
      }
    }
  }
  return land;
}

/**
 * Turns every patch of land smaller than `leastCells` in a land-share grid to
 * sea, then every such patch of sea to land, in place. A patch reaching the
 * west edge goes on at the east one. Land touching at a corner is one patch and
 * sea touching at a corner is two, which is how the coastlines are traced.
 */
export function* absorbSpecks(
  field: Float32Array,
  cols: number,
  rows: number,
  shore: number,
  leastCells: number,
): Generator<void, void, void> {
  for (const land of [true, false]) {
    const seen = new Uint8Array(field.length);
    const patch = new Int32Array(field.length);
    let steps = 0;
    for (let start = 0; start < field.length; start++) {
      if (start % (cols * ROWS_PER_STEP) === 0) yield;
      if (seen[start] || field[start] >= shore !== land) continue;
      seen[start] = 1;
      patch[0] = start;
      let size = 1;
      for (let at = 0; at < size; at++) {
        if (++steps % 60000 === 0) yield;
        const x = patch[at] % cols;
        const y = (patch[at] - x) / cols;
        for (let dy = -1; dy <= 1; dy++) {
          if (y + dy < 0 || y + dy >= rows) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (!land && dx !== 0 && dy !== 0) continue;
            const near = (y + dy) * cols + ((x + dx + cols) % cols);
            if (seen[near] || field[near] >= shore !== land) continue;
            seen[near] = 1;
            patch[size++] = near;
          }
        }
      }
      if (size >= leastCells || size === field.length) continue;
      for (let at = 0; at < size; at++) field[patch[at]] = land ? 0 : 1;
    }
  }
}
