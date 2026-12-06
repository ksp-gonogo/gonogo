import type { LiveRun, LiveRunFigures } from "@ksp-gonogo/sitrep-sdk/spine";

/**
 * A live run that keeps the craft's heating figures and nothing else: each
 * figure moves in straight lines between the `[ut, figures]` points given.
 */
export function heatingRun(
  points: readonly (readonly [ut: number, figures: LiveRunFigures])[],
): LiveRun {
  const startUt = points[0][0];
  const endUt = points[points.length - 1][0];
  const covers = (ut: number) => ut >= startUt && ut <= endUt;
  return {
    startUt,
    endUt,
    endReason: "landed",
    gaps: [],
    events: [],
    stateAt: (ut) =>
      covers(ut)
        ? {
            altitudeAsl: 40_000,
            orbitalSpeed: 2000,
            referenceBodyIndex: 1,
            sma: 400_000,
            ecc: 0.6,
            inc: 0,
            lan: 0,
            argPe: 0,
            meanAnomalyAtEpoch: 0,
            mu: 3.5316e12,
          }
        : undefined,
    spreadAt: () => undefined,
    figuresAt(ut) {
      if (!covers(ut)) return undefined;
      const next = points.findIndex(([at]) => at >= ut);
      if (next <= 0) return points[0][1];
      const [t0, a] = points[next - 1];
      const [t1, b] = points[next];
      const f = (ut - t0) / (t1 - t0);
      return Object.fromEntries(
        Object.entries(a).map(([k, v]) => [
          k,
          (v as number) +
            ((b as Record<string, number>)[k] - (v as number)) * f,
        ]),
      ) as LiveRunFigures;
    },
  };
}
