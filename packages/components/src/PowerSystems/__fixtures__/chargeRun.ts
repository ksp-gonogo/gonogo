import type { LiveRun, LiveRunEvent } from "@ksp-gonogo/sitrep-sdk/spine";

/**
 * A live run that keeps the craft's charge and nothing else: the charge moves
 * in straight lines between the `[ut, amount]` points given, and runs out at
 * each `emptyAt` and is full at each `fullAt`.
 */
export function chargeRun(
  points: readonly (readonly [ut: number, amount: number])[],
  { emptyAt = [], fullAt = [] }: { emptyAt?: number[]; fullAt?: number[] } = {},
): LiveRun {
  const events: LiveRunEvent[] = [
    ...emptyAt.map((ut) => ({
      kind: "condition" as const,
      ut,
      text: "Out of power",
      condition: "out-of-power",
    })),
    ...fullAt.map((ut) => ({
      kind: "resource-full" as const,
      ut,
      resource: "ElectricCharge",
    })),
  ].sort((a, b) => a.ut - b.ut);
  const startUt = points[0][0];
  const endUt = points[points.length - 1][0];
  return {
    startUt,
    endUt,
    endReason: "one orbit ahead",
    gaps: [],
    events,
    stateAt: () => undefined,
    spreadAt: () => undefined,
    storeAt(ut, resource) {
      if (resource !== "ElectricCharge" || ut < startUt || ut > endUt) {
        return undefined;
      }
      const next = points.findIndex(([at]) => at >= ut);
      if (next <= 0) return points[0][1];
      const [t0, a0] = points[next - 1];
      const [t1, a1] = points[next];
      return a0 + ((a1 - a0) * (ut - t0)) / (t1 - t0);
    },
  };
}
