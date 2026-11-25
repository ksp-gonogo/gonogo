/** The state a Timeline mark is drawn in: a condition to watch, or a failure. */
export type MarkTone = "caution" | "no-go";

/** One mark to place: where its bar is, how wide its whole label is, and how much it matters. */
export interface MarkSpec {
  /** The bar's distance from the track's left end, in px. */
  x: number;
  /** The width of the whole label, in px. */
  w: number;
  tone?: MarkTone;
  /** A mark with a higher value is placed before one with a lower, among marks of the same tone, and keeps its label when a tag has to take one in. */
  priority?: number;
}

/** Where a mark's label prints. A label cut short has the `width` it is cut to. */
export interface LabelSpot {
  left: number;
  above: boolean;
  width?: number;
}

/** Where marks print along a track: one entry per mark, `undefined` where the mark is in a tag. */
export interface MarkPlacement {
  labels: (LabelSpot | undefined)[];
  tags: { left: number; above: boolean; members: number[] }[];
  /** The marks left alone in a tag because no row had room for even a legible cut of their label and no other tag was in reach. */
  lone: number[];
}

/** The space left between two labels or tags in one row, in px. */
export const MARK_GAP_PX = 4;
/** The width of a tag, which holds a count, in px. */
export const TAG_WIDTH_PX = 26;
/** The farthest a tag may sit from the moment of its marks, in px, before it takes a label in. */
export const TAG_REACH_PX = 100;
/** The narrowest a label may be cut to and still read, in px. */
export const MIN_CUT_PX = 40;
/** How far inside a cut label its own bar must stand, in px. */
const BAR_MARGIN_PX = 6;

type Row = "above" | "below";
const ROWS: readonly Row[] = ["above", "below"];

interface Unit {
  x: number;
  members: number[];
}

/**
 * How much a mark matters when the track cannot print every label: a failure
 * first, then a condition, then a mark with a priority, then the rest.
 */
function severity(mark: MarkSpec): number {
  if (mark.tone === "no-go") return 3;
  if (mark.tone === "caution") return 2;
  return (mark.priority ?? 0) > 0 ? 1 : 0;
}

/**
 * Where each mark's label prints along a track `total` wide, in two rows, one
 * above the track and one below.
 *
 * Marks are placed most severe first, earliest first among equals. Each takes
 * the first row, above and then below, with room for its whole label centred on
 * its own bar. A failure is never merged: with no room it moves along to the
 * nearest gap. A mark that fits neither row joins a tag, a count that stands in
 * for the marks near it, which sits in whichever row has room within
 * `TAG_REACH_PX` of them, is as severe as its worst member, and takes a plan
 * step or progress label with it when no row has room. A mark left alone in a
 * tag prints as a label cut short to the room it has, when that is at least
 * `MIN_CUT_PX` wide.
 */
export function placeMarks(
  marks: readonly MarkSpec[],
  total: number,
): MarkPlacement {
  const labels: (LabelSpot | undefined)[] = marks.map(() => undefined);
  const tags: MarkPlacement["tags"] = [];
  /* What each row holds so far, as [left, right] spans. */
  const taken: Record<Row, [number, number][]> = { above: [], below: [] };
  const spec = (i: number) => marks[i] as MarkSpec;
  const sev = (i: number) => severity(spec(i));
  /* Severity first, then the mark's own priority, so a mark of a higher priority is placed first and is the last to give its label up. */
  const rank = (i: number) => sev(i) * 1000 + (spec(i).priority ?? 0);
  const free = (row: [number, number][], left: number, w: number) =>
    left >= 0 &&
    left + w <= total &&
    row.every(
      ([l, r]) => left + w + MARK_GAP_PX <= l || left >= r + MARK_GAP_PX,
    );
  const centred = (x: number, w: number) =>
    Math.min(Math.max(x - w / 2, 0), Math.max(total - w, 0));
  /* The free left edge nearest the centred one, within `reach` of it. */
  const spot = (row: [number, number][], x: number, w: number, reach: number) =>
    [
      centred(x, w),
      ...row.flatMap(([l, r]) => [l - MARK_GAP_PX - w, r + MARK_GAP_PX]),
    ]
      .filter(
        (left) => free(row, left, w) && Math.abs(left - centred(x, w)) <= reach,
      )
      .sort(
        (p, q) => Math.abs(p - centred(x, w)) - Math.abs(q - centred(x, w)),
      )[0];
  const joined = (a: Unit, b: Unit): Unit => {
    const members = [...a.members, ...b.members];
    return {
      x: members.reduce((sum, m) => sum + spec(m).x, 0) / members.length,
      members,
    };
  };

  const order = marks
    .map((_, i) => i)
    .sort((p, q) => rank(q) - rank(p) || spec(p).x - spec(q).x);
  const left: number[] = [];
  for (const i of order) {
    const { x, w } = spec(i);
    const at = centred(x, w);
    const row = ROWS.find((r) => free(taken[r], at, w));
    if (row) {
      taken[row].push([at, at + w]);
      labels[i] = { left: at, above: row === "above" };
      continue;
    }
    if (sev(i) !== 3) {
      left.push(i);
      continue;
    }
    const found = ROWS.map((r) => ({
      r,
      at: spot(taken[r], x, w, total),
    })).find((f) => f.at !== undefined);
    const r = found?.r ?? "above";
    const placedAt = found?.at ?? at;
    taken[r].push([placedAt, placedAt + w]);
    labels[i] = { left: placedAt, above: r === "above" };
  }

  const units: Unit[] = [];
  for (const i of left.sort((p, q) => spec(p).x - spec(q).x)) {
    let unit: Unit = { x: spec(i).x, members: [i] };
    while (units.length > 0) {
      const last = units[units.length - 1] as Unit;
      if (Math.abs(last.x - unit.x) >= TAG_WIDTH_PX + MARK_GAP_PX) break;
      units.pop();
      unit = joined(last, unit);
    }
    units.push(unit);
  }
  const unlabel = (i: number) => {
    const at = labels[i] as LabelSpot;
    const row = at.above ? taken.above : taken.below;
    const idx = row.findIndex(([l]) => l === at.left);
    if (idx >= 0) row.splice(idx, 1);
    labels[i] = undefined;
  };
  const merge = () => {
    units.sort((p, q) => p.x - q.x);
    let m = 0;
    while (m < units.length - 1) {
      const a = units[m] as Unit;
      const b = units[m + 1] as Unit;
      if (Math.abs(a.x - b.x) < TAG_WIDTH_PX + MARK_GAP_PX)
        units.splice(m, 2, joined(a, b));
      else m += 1;
    }
  };
  for (let guard = 0; guard < 40; guard += 1) {
    const snapshot = { above: [...taken.above], below: [...taken.below] };
    const spots: { unit: Unit; row: Row; at: number }[] = [];
    let failed: number | undefined;
    units.forEach((unit, k) => {
      if (failed !== undefined) return;
      for (const r of ROWS) {
        const at = spot(taken[r], unit.x, TAG_WIDTH_PX, TAG_REACH_PX);
        if (at === undefined) continue;
        taken[r].push([at, at + TAG_WIDTH_PX]);
        spots.push({ unit, row: r, at });
        return;
      }
      failed = k;
    });
    if (failed === undefined) {
      for (const s of spots)
        tags.push({
          left: s.at,
          above: s.row === "above",
          members: s.unit.members,
        });
      break;
    }
    taken.above = snapshot.above;
    taken.below = snapshot.below;
    const k = failed;
    const stuck = units[k] as Unit;
    /* A plan step or progress label in the way goes into the tag; with none, any label but a failure within reach. */
    const nearest = (
      reach: (w: number) => number,
      allowed: (i: number) => boolean,
    ) =>
      marks
        .map((_, i) => i)
        .filter(
          (i) =>
            labels[i] !== undefined &&
            allowed(i) &&
            Math.abs(spec(i).x - stuck.x) < reach(spec(i).w),
        )
        .sort(
          (p, q) =>
            rank(p) - rank(q) ||
            Math.abs(spec(p).x - stuck.x) - Math.abs(spec(q).x - stuck.x),
        )[0];
    const giveUp = nearest(
      (w) => TAG_WIDTH_PX + w / 2,
      (i) => sev(i) < 2,
    );
    if (giveUp !== undefined) {
      unlabel(giveUp);
      units.push({ x: spec(giveUp).x, members: [giveUp] });
      merge();
      continue;
    }
    const before = units[k - 1];
    const after = units[k + 1];
    const other =
      before &&
      (!after || Math.abs(before.x - stuck.x) <= Math.abs(after.x - stuck.x))
        ? k - 1
        : k + 1;
    if (units[other]) {
      const lo = Math.min(k, other);
      units.splice(lo, 2, joined(units[lo] as Unit, units[lo + 1] as Unit));
      continue;
    }
    /* The only tag left has no room: any label but a failure within its reach goes into it, and failing that it is drawn where its marks are. */
    const any = nearest(
      (w) => TAG_REACH_PX + w / 2,
      (i) => sev(i) < 3,
    );
    if (any !== undefined) {
      unlabel(any);
      units.push({ x: spec(any).x, members: [any] });
      merge();
      continue;
    }
    tags.push({
      left: Math.max(stuck.x - TAG_WIDTH_PX / 2, 0),
      above: true,
      members: stuck.members,
    });
    break;
  }

  /* A mark alone in a tag prints its label cut to the room it has, centred on its own bar. */
  const lone: number[] = [];
  for (const tag of [...tags]) {
    const only = tag.members[0];
    if (tag.members.length !== 1 || only === undefined) continue;
    const { x, w } = spec(only);
    const occupied: Record<Row, [number, number][]> = {
      above: [...taken.above],
      below: [...taken.below],
    };
    const own = (tag.above ? occupied.above : occupied.below).findIndex(
      ([l]) => l === tag.left,
    );
    if (own >= 0) (tag.above ? occupied.above : occupied.below).splice(own, 1);
    /* The free stretch of a row around the bar, and the label cut to it, as near the bar's centre as the stretch allows. */
    const fits = ROWS.map((r) => {
      const spans = occupied[r];
      if (spans.some(([l, rr]) => l - MARK_GAP_PX < x && x < rr + MARK_GAP_PX))
        return { r, width: 0, at: 0 };
      const from = Math.max(
        0,
        ...spans
          .filter(([, rr]) => rr + MARK_GAP_PX <= x)
          .map(([, rr]) => rr + MARK_GAP_PX),
      );
      const to = Math.min(
        total,
        ...spans
          .filter(([l]) => l - MARK_GAP_PX >= x)
          .map(([l]) => l - MARK_GAP_PX),
      );
      const width = Math.min(w, to - from);
      const at = Math.min(Math.max(x - width / 2, from), to - width);
      /* The cut label still has to stand over its own bar. */
      const over = Math.min(x - at, at + width - x) >= BAR_MARGIN_PX;
      return { r, width: over ? width : 0, at };
    }).sort((p, q) => q.width - p.width)[0];
    if (!fits || fits.width < MIN_CUT_PX) {
      /* No room for a legible cut: the mark joins the nearest other tag within reach, and only with none is it left in a tag of its own. */
      const near = tags
        .filter((t) => t !== tag)
        .map((t) => ({ t, d: Math.abs(t.left + TAG_WIDTH_PX / 2 - x) }))
        .filter(({ d }) => d <= TAG_REACH_PX)
        .sort((p, q) => p.d - q.d)[0];
      if (near) {
        near.t.members.push(only);
        near.t.members.sort((p, q) => spec(p).x - spec(q).x);
        tags.splice(tags.indexOf(tag), 1);
      } else lone.push(only);
      continue;
    }
    tags.splice(tags.indexOf(tag), 1);
    taken.above = occupied.above;
    taken.below = occupied.below;
    (fits.r === "above" ? taken.above : taken.below).push([
      fits.at,
      fits.at + fits.width,
    ]);
    labels[only] = {
      left: fits.at,
      above: fits.r === "above",
      ...(fits.width < w ? { width: fits.width } : {}),
    };
  }
  return { labels, tags, lone };
}
