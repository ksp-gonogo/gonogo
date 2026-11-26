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

/** The sample of `samples`, in time order, at the moment nearest `t`, when it is within half a second of it. */
function nearest(
  samples: readonly ResourceSample[],
  t: number,
): ResourceSample | undefined {
  let lo = 0;
  let hi = samples.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  const best = [samples[lo - 1], samples[lo]]
    .filter((s): s is ResourceSample => s !== undefined)
    .sort((a, b) => Math.abs(a.t - t) - Math.abs(b.t - t))[0];
  return best && Math.abs(best.t - t) <= 0.5 ? best : undefined;
}

/**
 * The flight of a plan whose models name the two ends of a figure they cannot
 * read, from the flight with the models as they are and the two flown with each
 * end. The flight itself is the nominal one. Each condition event takes the
 * earliest and latest time any of the flights reaches it, and `possible` where
 * a flight does not reach it at all. Each resource sample carries, for every
 * amount, the least and most that amount takes across the flights at the same
 * moment.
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

  const resources = nominal.resources?.map((sample) => {
    const beside = others
      .map((run) =>
        run.resources ? nearest(run.resources, sample.t) : undefined,
      )
      .filter((s): s is ResourceSample => s !== undefined);
    if (beside.length === 0) return sample;
    const amounts: ResourceSample["amounts"] = Object.fromEntries(
      Object.entries(sample.amounts).map(([resource, held]) => {
        const seen = [
          held.current,
          ...beside.flatMap((s) => {
            const other = s.amounts[resource];
            return other ? [other.current] : [];
          }),
        ];
        return [
          resource,
          { ...held, low: Math.min(...seen), high: Math.max(...seen) },
        ];
      }),
    );
    return { ...sample, amounts };
  });
  return { ...nominal, events: merged, ...(resources ? { resources } : {}) };
}
