import type { ResourceSample } from "./types";

/* How far an amount may lie off the straight line between the entries either side and still be read from it: a millionth of its store's size. */
const OFF_LINE = 1e-6;
/* The longest stretch left out, in seconds, so the parts' flows, which vary with the craft's place, are given at least as often as the parts' frames are on a coast. */
const MOST_APART = 60;

type Figure = "current" | "low" | "high";
const FIGURES: readonly Figure[] = ["current", "low", "high"];

/**
 * A run's resource series with every entry left out that the straight line
 * between the entries kept either side of it already gives: every amount, and
 * either end of its range, within a millionth of its store's size of that
 * line, the same parts making or drawing the same resources, and the star's
 * light unchanged. The first and last entries, every entry where something
 * turns, and an entry at least every minute are kept, so the series read as
 * straight lines between its entries gives every amount it gave before, and
 * each part's flow no more than a minute old.
 */
export function keepTurns(series: readonly ResourceSample[]): ResourceSample[] {
  const keeper = new TurnKeeper();
  for (const entry of series) keeper.push(entry);
  return [...keeper.kept];
}

/**
 * {@link keepTurns} as the series is recorded: each entry pushed either stays
 * or takes the place of the one before it, when that one lies on the line
 * from the entry before it to this one. The last entry pushed is always the
 * last of `kept`.
 */
export class TurnKeeper {
  /*
   * A run that coasts for days is sampled every second or so, and each entry
   * carries every store the models declare. Held whole, that series is
   * hundreds of megabytes for nothing a straight line does not already give.
   */
  readonly kept: ResourceSample[] = [];
  /* The entries left out since the last one kept: a curve lies furthest from its chord near the middle, so the middle one is held to the line as well. */
  private left: ResourceSample[] = [];

  push(next: ResourceSample): void {
    const kept = this.kept;
    if (kept.length >= 2) {
      const from = kept[kept.length - 2];
      const held = kept[kept.length - 1];
      const middle = this.left[Math.floor(this.left.length / 2)];
      if (
        next.t - from.t <= MOST_APART &&
        from.sunlit === held.sunlit &&
        held.sunlit === next.sunlit &&
        sameFlows(from.parts, held.parts) &&
        sameFlows(from.parts, next.parts) &&
        onLine(from, held, next) &&
        (middle === undefined || onLine(from, middle, next))
      ) {
        this.left.push(held);
        kept[kept.length - 1] = next;
        return;
      }
      this.left = [];
    }
    kept.push(next);
  }
}

/** True where the same parts make or draw the same resources. */
function sameFlows(
  a: ResourceSample["parts"],
  b: ResourceSample["parts"],
): boolean {
  const ids = Object.keys(a);
  if (ids.length !== Object.keys(b).length) return false;
  for (const id of ids) {
    const x = a[id];
    const y = b[id];
    if (!y) return false;
    const names = Object.keys(x);
    if (names.length !== Object.keys(y).length) return false;
    for (const name of names) if (y[name] === undefined) return false;
  }
  return true;
}

/** True where every amount of `b`, and either end of its range, lies on the line from `a` to `c`, and none appears or goes between them. */
function onLine(
  a: ResourceSample,
  b: ResourceSample,
  c: ResourceSample,
): boolean {
  const span = c.t - a.t;
  if (!(b.t > a.t) || !(c.t > b.t)) return false;
  const share = (b.t - a.t) / span;
  const names = Object.keys(b.amounts);
  if (
    names.length !== Object.keys(a.amounts).length ||
    names.length !== Object.keys(c.amounts).length
  )
    return false;
  for (const name of names) {
    const x = a.amounts[name];
    const y = b.amounts[name];
    const z = c.amounts[name];
    if (!x || !y || !z) return false;
    if (x.max !== y.max || y.max !== z.max) return false;
    const slack = OFF_LINE * Math.max(1, y.max);
    for (const figure of FIGURES) {
      const p = x[figure];
      const q = y[figure];
      const r = z[figure];
      if (p === undefined && q === undefined && r === undefined) continue;
      if (p === undefined || q === undefined || r === undefined) return false;
      if (Math.abs(q - (p + (r - p) * share)) > slack) return false;
    }
  }
  return true;
}
