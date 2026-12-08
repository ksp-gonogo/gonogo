import type { ChartSeries } from "@ksp-gonogo/ui-kit";

/** The value at `at` on the line through `xs` and `ys`, which `at` lies within. */
function valueOn(
  xs: readonly number[],
  ys: readonly number[],
  at: number,
): number {
  let i = 1;
  while (i < xs.length - 1 && xs[i] < at) i++;
  const share = (at - xs[i - 1]) / (xs[i] - xs[i - 1]);
  return ys[i - 1] + (ys[i] - ys[i - 1]) * share;
}

function cutOne(series: ChartSeries, edge: number): ChartSeries {
  const { x, y, y2, breaks, bridges, spread } = series.data;
  let last = -1;
  while (last + 1 < x.length && x[last + 1] < edge) last++;
  if (last < 0 || last === x.length - 1) return series;
  const next = last + 1;
  const bridge = bridges?.find((b) => b.to === next);
  const joined =
    series.type !== "scatter" &&
    !breaks?.includes(next) &&
    bridge?.swing === undefined;
  const atEdge = (ys: readonly number[], via: readonly number[] = []) => {
    if (!joined) return Number.NaN;
    if (series.type === "step") return ys[last];
    const through = via.length > 0 && bridge ? bridge.t : [];
    return valueOn(
      [x[last], ...through, x[next]],
      [ys[last], ...via, ys[next]],
      edge,
    );
  };
  /* Everything before the edge goes blank, so none of it widens the value axis. */
  const cut = (ys: readonly number[], value: number) =>
    ys.map((v, i) => {
      if (i < last) return Number.NaN;
      return i === last ? value : v;
    });
  return {
    ...series,
    data: {
      ...series.data,
      x: x.map((v, i) => (i === last ? edge : v)),
      y: cut(y, atEdge(y, bridge?.v)),
      ...(y2 ? { y2: cut(y2, atEdge(y2)) } : {}),
      ...(spread
        ? {
            spread: {
              lo: cut(spread.lo, atEdge(spread.lo)),
              hi: cut(spread.hi, atEdge(spread.hi)),
            },
          }
        : {}),
      ...(bridges
        ? {
            bridges: bridges.map((b) => {
              if (b.to !== next) return b;
              const keep = b.t.findIndex((t) => t > edge);
              const from = keep < 0 ? b.t.length : keep;
              return { ...b, t: b.t.slice(from), v: b.v.slice(from) };
            }),
          }
        : {}),
    },
  };
}

/**
 * Each series cut at the left edge of a time plot: the sample before the edge
 * moves onto it, at the value the line to the next sample has there. Where the
 * two are not joined it draws nothing.
 */
export function cutAtLeftEdge(
  series: readonly ChartSeries[],
  edge: number,
): ChartSeries[] {
  return series.map((s) => cutOne(s, edge));
}
