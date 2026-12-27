import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import type { ChargeTrendDirection } from "./chargeTrend";

export interface Contribution {
  flightId: number;
  partTitle: string;
  /** Zero when nothing was reported; read `flowKnown` before believing it. */
  flow: number;
  /** Whether `flow` is a measurement: a part can be listed on its `nominalFlow` alone, and an unmeasured panel is not a panel in shadow. */
  flowKnown: boolean;
  nominalFlow?: number;
}

/** The decimals a net rate is written with. */
export const NET_DECIMALS = 2;

/** Whether a net rate, in units a second, is written as 0.00, which every label that says which way a store moves takes as not moving. */
export function readsAsNoFlow(net: number): boolean {
  return Number(net.toFixed(NET_DECIMALS)) === 0;
}

export type NetTone = "go" | "warn" | "neutral";

/**
 * The tone of NET, from whether the prediction has the store running out
 * before it ends. Neutral with no prediction to say, while a process with no
 * published rate runs, since its draw is missing from what was predicted, and
 * while the store is draining, though it outlasts the prediction.
 */
export function netToneOf(
  runsOut: boolean | undefined,
  unratedCount: number,
  trend: ChargeTrendDirection | undefined,
): NetTone {
  if (runsOut) return "warn";
  return runsOut === undefined || unratedCount > 0 || trend === "draining"
    ? "neutral"
    : "go";
}

/** Spaces a camelCase resource id so its word breaks survive the uppercase transform. */
export function splitCamel(s: string): string {
  return s.replace(/([a-z])([A-Z])/g, "$1 $2");
}

export function formatUnits(v: number): string {
  if (!Number.isFinite(v)) return NULL_DISPLAY;
  if (Math.abs(v) >= 10_000) return `${(v / 1000).toFixed(1)}k`;
  if (Math.abs(v) >= 100) return v.toFixed(0);
  return v.toFixed(1);
}

/**
 * How many parts run a process that draws or yields `resource` with no published rate (a converter, a drill, a fuel cell), which each row says through `unratedProcess`. A part with a rate is counted by its rate instead, and a part that only stores is never counted.
 */
export function countUnratedProcesses(
  parts: ReadonlyArray<{ flightId: number }>,
  liveByFlightId: ReadonlyMap<
    number,
    {
      resources?: Record<
        string,
        { flow?: number; nominalFlow?: number } | undefined
      >;
    }
  >,
  resource: string,
): number {
  let count = 0;
  for (const part of parts) {
    const row = liveByFlightId.get(part.flightId)?.resources?.[resource];
    if (!row || !("unratedProcess" in row) || row.unratedProcess !== true) {
      continue;
    }
    const rated =
      (typeof row.flow === "number" && row.flow !== 0) ||
      (typeof row.nominalFlow === "number" && row.nominalFlow !== 0);
    if (!rated) count += 1;
  }
  return count;
}
