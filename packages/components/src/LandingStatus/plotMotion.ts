import type { PlotLayer } from "@ksp-gonogo/sitrep-sdk";

/** A plot's two axes, and the marks another plot has too: where the craft is, and where it comes down. */
export interface Framed {
  xDomain: readonly [number, number];
  yDomain: readonly [number, number];
  craft?: Point;
  touchdown?: Point;
}

/** A range for each axis. */
export interface Domains {
  xDomain: [number, number];
  yDomain: [number, number];
}

type Point = { x: number; y: number };

/** One axis of a plot: its range, and what it has of the two marks. */
interface Axis {
  range: readonly [number, number];
  craft?: number;
  touchdown?: number;
}

/** The least the two marks stand apart, as a share of the plot, for the pair of them to set its scale. */
const APART = 0.04;

export const mix = (a: number, b: number, share: number) => a + (b - a) * share;

/** 0 up to `from`, 1 past `to`, and evenly between them. */
export const ramp = (at: number, from: number, to: number) =>
  Math.min(1, Math.max(0, (at - from) / (to - from)));

/** Slow away, slow to rest. */
export const ease = (p: number) =>
  p < 0.5 ? 4 * p ** 3 : 1 - (2 - 2 * p) ** 3 / 2;

const shareOf = (v: number, [low, high]: readonly [number, number]) =>
  (v - low) / (high - low);

/**
 * The range each of two plots is drawn over on one axis, `share` of the way
 * from the first to the second. Each starts or ends at its own range, and in
 * between the marks they both have fall at the same share of both, so one can
 * give way to the other with neither mark seen to jump. Where the craft and
 * the touchdown stand apart in both plots the two of them set the scale.
 * Otherwise the craft is held and the scale runs from one plot's to the
 * other's, and with no craft in one of them each keeps its own range.
 */
function axisBetween(
  a: Axis,
  b: Axis,
  share: number,
): [[number, number], [number, number]] {
  const own = ({ range }: Axis): [number, number] => [range[0], range[1]];
  if (a.craft === undefined || b.craft === undefined) return [own(a), own(b)];
  const craftA = shareOf(a.craft, a.range);
  const craftB = shareOf(b.craft, b.range);
  const craft = mix(craftA, craftB, share);

  if (a.touchdown !== undefined && b.touchdown !== undefined) {
    const apartA = shareOf(a.touchdown, a.range) - craftA;
    const apartB = shareOf(b.touchdown, b.range) - craftB;
    const sameWay = apartA * apartB > 0;
    if (sameWay && Math.min(Math.abs(apartA), Math.abs(apartB)) > APART) {
      const apart = mix(apartA, apartB, share);
      const through = (at: number, touchdown: number): [number, number] => {
        const span = (touchdown - at) / apart;
        const low = at - craft * span;
        return [low, low + span];
      };
      return [through(a.craft, a.touchdown), through(b.craft, b.touchdown)];
    }
  }

  const spanA = a.range[1] - a.range[0];
  const spanB = b.range[1] - b.range[0];
  const span = spanA * (spanB / spanA) ** share;
  const around = (at: number): [number, number] => {
    const low = at - craft * span;
    return [low, low + span];
  };
  return [around(a.craft), around(b.craft)];
}

/** What each of two plots is drawn over, `share` of the way from the first to the second: see {@link axisBetween}. */
export function domainsBetween(
  a: Framed,
  b: Framed,
  share: number,
): [Domains, Domains] {
  const axis = (plot: Framed, along: "x" | "y"): Axis => ({
    range: along === "x" ? plot.xDomain : plot.yDomain,
    craft: plot.craft?.[along],
    touchdown: plot.touchdown?.[along],
  });
  const [xa, xb] = axisBetween(axis(a, "x"), axis(b, "x"), share);
  const [ya, yb] = axisBetween(axis(a, "y"), axis(b, "y"), share);
  return [
    { xDomain: xa, yDomain: ya },
    { xDomain: xb, yDomain: yb },
  ];
}

/** Where a plot draws the craft and the touchdown, from the marks it draws. */
export function marksOf(
  layers: readonly PlotLayer[],
): Pick<Framed, "craft" | "touchdown"> {
  const markAt = (id: string): Point | undefined => {
    const layer = layers.find((l) => l.kind === "marker" && l.id === id);
    return layer?.kind === "marker" ? layer.at : undefined;
  };
  return {
    craft: markAt("vessel"),
    touchdown: markAt("touchdown-place") ?? markAt("site"),
  };
}
