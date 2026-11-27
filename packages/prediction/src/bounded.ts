import type { PilotEvent, PredictionModel } from "@ksp-gonogo/sitrep-sdk";
import type { PredictionRun, ResourceSample } from "./types";

/** True when any model names the two ends of a figure it cannot read. */
export const hasBounds = (models: readonly PredictionModel[] | undefined) =>
  models?.some((m) => m.bounds !== undefined) ?? false;

/** The models of a flight that was given the link's rate along it: each model's `linked` variant where it has one, and the model itself where it has none. */
export function modelsLinked(
  models: readonly PredictionModel[] | undefined,
): PredictionModel[] {
  return (models ?? []).map((m) => m.linked ?? m);
}

/** The models of one flight at one end of their bounds: each model's own variant where it has one, and the model itself where it has none. */
export function modelsAt(
  models: readonly PredictionModel[] | undefined,
  end: "least" | "most" | "nominal",
): PredictionModel[] {
  return (models ?? []).map((m) => {
    const { bounds, ...own } = m;
    return end === "nominal" || !bounds ? own : bounds[end];
  });
}

const sameEvent = (a: PilotEvent, b: PilotEvent) =>
  a.kind === b.kind &&
  a.text === b.text &&
  a.condition === b.condition &&
  (a.projected ?? false) === (b.projected ?? false);

/** A resource series read forward in time as straight lines between its entries. */
class SeriesReader {
  private next = 0;
  constructor(private readonly series: readonly ResourceSample[]) {}

  /* The entries either side of `t` and how far between them it is, or `undefined` outside the series. Each `t` asked must be no earlier than the last. */
  private place(t: number) {
    const series = this.series;
    if (series.length === 0) return undefined;
    if (t < series[0].t || t > series[series.length - 1].t) return undefined;
    while (this.next < series.length - 1 && series[this.next].t < t)
      this.next += 1;
    const after = series[this.next];
    if (after.t === t || this.next === 0)
      return { before: after, after, share: 0 };
    const before = series[this.next - 1];
    return { before, after, share: (t - before.t) / (after.t - before.t) };
  }

  /** The amount of `resource` at `t`, or `undefined` where the series does not reach `t` or does not hold it. */
  current(t: number, resource: string): number | undefined {
    const at = this.place(t);
    if (!at) return undefined;
    const a = at.before.amounts[resource]?.current;
    const b = at.after.amounts[resource]?.current;
    if (a === undefined || b === undefined) return undefined;
    return a + (b - a) * at.share;
  }

  /** The entry at or before `t`, whose flows, light and store sizes hold until the next. */
  entry(t: number): ResourceSample | undefined {
    const at = this.place(t);
    if (!at) return undefined;
    return at.share === 0 ? at.after : at.before;
  }
}

/**
 * The flight of a plan whose models name the two ends of a figure they cannot
 * read, from the flight with the models as they are and the two flown with each
 * end. The flight itself is the nominal one. Each condition event takes the
 * earliest and latest time any of the flights reaches it, and `possible` where
 * a flight does not reach it at all. Each resource sample carries, for every
 * amount, the least and most that amount takes across the flights at the same
 * moment, each flight's series read as straight lines between its entries.
 */
export function mergeBounds<
  R extends Pick<PredictionRun, "events" | "resources">,
>(nominal: R, least: R, most: R): R {
  const others = [least, most];
  const merged: PilotEvent[] = nominal.events.map((e) => {
    if (e.kind !== "condition") return e;
    const times = [e.t, ...(e.latestT !== undefined ? [e.latestT] : [])];
    let missing = false;
    for (const run of others) {
      const match = run.events.find((o) => sameEvent(e, o));
      if (!match) {
        missing = true;
        continue;
      }
      times.push(
        match.t,
        ...(match.latestT !== undefined ? [match.latestT] : []),
      );
    }
    const earliest = Math.min(...times);
    const latest = Math.max(...times);
    return {
      ...e,
      t: earliest,
      ...(latest > earliest ? { latestT: latest } : {}),
      ...(missing ? { possible: true } : {}),
    };
  });
  /* A condition event only one of the flights at the ends reaches, which the nominal flight does not, may happen. */
  for (const run of others)
    for (const o of run.events) {
      if (o.kind !== "condition") continue;
      if (merged.some((e) => sameEvent(e, o))) continue;
      merged.push({ ...o, possible: true });
    }
  merged.sort((a, b) => a.t - b.t);

  const resources = nominal.resources && mergeSeries(nominal.resources, others);
  return { ...nominal, events: merged, ...(resources ? { resources } : {}) };
}

/**
 * The nominal series with the least and most of every amount across the three
 * flights: at every entry of any of them within the nominal flight, and at
 * every moment two of them cross, where the least or the most passes from one
 * flight to another.
 */
function mergeSeries(
  nominal: readonly ResourceSample[],
  others: readonly Pick<PredictionRun, "resources">[],
): ResourceSample[] {
  if (nominal.length === 0) return [];
  const from = nominal[0].t;
  const to = nominal[nominal.length - 1].t;
  const all = [nominal, ...others.map((run) => run.resources ?? [])];
  const moments = new Set<number>();
  for (const series of all)
    for (const entry of series)
      if (entry.t >= from && entry.t <= to) moments.add(entry.t);
  const sorted = [...moments].sort((a, b) => a - b);
  /* Where two flights cross between two moments, the least or most turns there. */
  const crossings: number[] = [];
  const readers = all.map((series) => new SeriesReader(series));
  const base = new SeriesReader(nominal);
  let before:
    | { t: number; values: Map<string, (number | undefined)[]> }
    | undefined;
  for (const t of sorted) {
    const names = Object.keys(base.entry(t)?.amounts ?? {});
    const values = new Map(
      names.map((name) => [name, readers.map((r) => r.current(t, name))]),
    );
    if (before)
      for (const [name, now] of values) {
        const was = before.values.get(name);
        if (!was) continue;
        for (let i = 0; i < now.length; i++)
          for (let j = i + 1; j < now.length; j++) {
            const [a0, b0, a1, b1] = [was[i], was[j], now[i], now[j]];
            if (
              a0 === undefined ||
              b0 === undefined ||
              a1 === undefined ||
              b1 === undefined
            )
              continue;
            const d0 = a0 - b0;
            const d1 = a1 - b1;
            if ((d0 < 0 && d1 > 0) || (d0 > 0 && d1 < 0))
              crossings.push(before.t + ((t - before.t) * d0) / (d0 - d1));
          }
      }
    before = { t, values };
  }
  const merged = [...new Set([...sorted, ...crossings])].sort((a, b) => a - b);
  const at = all.map((series) => new SeriesReader(series));
  const own = new SeriesReader(nominal);
  return merged.flatMap((t) => {
    const entry = own.entry(t);
    if (!entry) return [];
    const amounts: ResourceSample["amounts"] = Object.fromEntries(
      Object.entries(entry.amounts).map(([resource, held]) => {
        const seen = at
          .map((reader) => reader.current(t, resource))
          .filter((v): v is number => v !== undefined);
        const current = seen[0] ?? held.current;
        return [
          resource,
          seen.length > 1
            ? {
                ...held,
                current,
                low: Math.min(...seen),
                high: Math.max(...seen),
              }
            : { ...held, current },
        ];
      }),
    );
    return [{ ...entry, t, amounts }];
  });
}
