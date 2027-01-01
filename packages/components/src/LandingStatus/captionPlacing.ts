/** Finds room in a plot for its words, in the plot's own pixels, so none of them touches a curve, a mark or another. */

export interface Spot {
  x: number;
  y: number;
}

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What a plot already holds, which words keep clear of. */
export interface Taken {
  width: number;
  height: number;
  /** Each line drawn, as the points it runs through. */
  curves: (readonly Spot[])[];
  /** Marks, and words already placed. */
  boxes: Box[];
}

/** The width of one character of a label, the height of its letters, and the space kept round both: the chart's own label type. */
const CHAR_PX = 5.8;
const LETTERS_PX = 9;
const CLEAR_PX = 3;

/** How far from its mark a label may sit and still read as that mark's. */
const REACHES_PX = [9, 15, 22, 30] as const;

/** The eight ways out from a mark, as shares of the label's own half width and height. */
export type Side =
  | "right"
  | "left"
  | "above"
  | "below"
  | "above-left"
  | "above-right"
  | "below-left"
  | "below-right";

const WAY: Readonly<Record<Side, readonly [number, number]>> = {
  right: [1, 0],
  left: [-1, 0],
  above: [0, -1],
  below: [0, 1],
  "above-left": [-1, -1],
  "above-right": [1, -1],
  "below-left": [-1, 1],
  "below-right": [1, 1],
};

export function boxAround(at: Spot, width: number, height: number): Box {
  return {
    x0: at.x - width / 2,
    x1: at.x + width / 2,
    y0: at.y - height / 2,
    y1: at.y + height / 2,
  };
}

const overlap = (a: Box, b: Box): boolean =>
  a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

/** Whether the stretch of line from `a` to `b` passes through the box: the stretch cut down to what lies between each pair of its sides, until nothing is left. */
function crosses(a: Spot, b: Spot, box: Box): boolean {
  let from = 0;
  let to = 1;
  for (const [start, run, low, high] of [
    [a.x, b.x - a.x, box.x0, box.x1],
    [a.y, b.y - a.y, box.y0, box.y1],
  ]) {
    if (run === 0) {
      if (start < low || start > high) return false;
      continue;
    }
    const one = (low - start) / run;
    const other = (high - start) / run;
    from = Math.max(from, Math.min(one, other));
    to = Math.min(to, Math.max(one, other));
  }
  return from <= to;
}

/** True where the box lies inside the plot and on nothing already in it. */
export function isClear(box: Box, taken: Taken): boolean {
  if (box.x0 < 0 || box.y0 < 0) return false;
  if (box.x1 > taken.width || box.y1 > taken.height) return false;
  if (taken.boxes.some((b) => overlap(box, b))) return false;
  return !taken.curves.some((curve) =>
    curve.some((p, i) => i > 0 && crosses(curve[i - 1], p, box)),
  );
}

/** The room a label takes with its clearance. */
export function labelBox(at: Spot, text: string): Box {
  return boxAround(
    at,
    text.length * CHAR_PX + 2 * CLEAR_PX,
    LETTERS_PX + 2 * CLEAR_PX,
  );
}

/**
 * Where the middle of a label for the mark at `mark` goes: the nearest clear
 * place to it, trying `sides` in order at each distance. The place found is
 * taken. Nothing where there is no room, and the label is then left off.
 */
export function placeBeside(
  mark: Spot,
  text: string,
  sides: readonly Side[],
  taken: Taken,
): Spot | undefined {
  const half = labelBox({ x: 0, y: 0 }, text);
  for (const reach of REACHES_PX) {
    for (const side of sides) {
      const [across, down] = WAY[side];
      const slant = across !== 0 && down !== 0 ? Math.SQRT1_2 : 1;
      const at = {
        x: mark.x + across * (half.x1 - CLEAR_PX + reach * slant),
        y: mark.y + down * (half.y1 - CLEAR_PX + reach * slant),
      };
      const box = labelBox(at, text);
      if (!isClear(box, taken)) continue;
      taken.boxes.push(box);
      return at;
    }
  }
  return undefined;
}

/** The first of `spots` a label centred on it is clear at, which it then takes. */
export function placeAt(
  spots: readonly Spot[],
  text: string,
  taken: Taken,
): Spot | undefined {
  const at = spots.find((spot) => isClear(labelBox(spot, text), taken));
  if (at) taken.boxes.push(labelBox(at, text));
  return at;
}
