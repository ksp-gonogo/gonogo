import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import type { LiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { formatUnits, readsAsNoFlow } from "./flow";

/** The resource a craft's batteries hold, as the prediction names it. */
const ELECTRIC_CHARGE = "ElectricCharge";

/** The condition the prediction states when the craft's charge is gone. */
const OUT_OF_POWER = "out-of-power";

/** Two amounts of charge closer than this share of the capacity are the same amount, to within rounding. */
const SAME_WITHIN = 1e-6;

export type ChargeTrendDirection = "charging" | "draining" | "steady";

export interface ChargeTrend {
  direction: ChargeTrendDirection;
  /** Seconds until the prediction has the stored charge run out; present only while that is ahead. */
  secondsToEmpty: number | undefined;
  /** Seconds until the prediction has the store full; present only while that is ahead and the charge does not run out first. */
  secondsToFull: number | undefined;
  /** The store is already at capacity (charging) or already empty (draining), so there is no time to give. */
  atLimit: boolean;
  /** The figures are carried forward from a report that stopped arriving, not measured now. */
  modelled?: boolean;
  /** What the modelled mark means in words, naming the held grade and when the report came. */
  modelledCaption?: string;
  /** The UT the prediction has the charge running out at, once that is behind now. */
  emptySinceUt?: Value<"ut">;
}

/** What the live run predicts of the craft's stored charge, read at one instant. */
export interface ChargeOutlook {
  trend: ChargeTrend;
  /** The stored charge the run has at that instant. */
  stored: number;
  /** Whether the run has the charge gone at that instant or running out before the run ends. */
  runsOut: boolean;
}

/**
 * What the live run predicts of the stored charge at `nowUt`: when it next
 * runs out or fills, or which way it is moving when it does neither. Undefined
 * while there is no run, the run does not cover that instant, or no model in it
 * keeps the craft's charge, so an absent prediction is never drawn as a level
 * store. `measured` is the stored charge a current
 * report gives: a run that has the store empty while the report has charge in
 * it is behind the report, and nothing is said of the store from it.
 * `measuredNet` is the net flow a current report gives, in units a second, and
 * with none the flow is what the run moves the store by over the next second.
 * While that is falling and the run has no loss of power ahead, the store reads
 * as draining with no time, never as filling or level. A flow that is written
 * as 0.00 is level: the store is full where it is written as its capacity, and
 * steady where it is not and the run does not fill it. A store the report has
 * at capacity reads as full, with no time to full.
 */
export function chargeOutlook(
  run: LiveRun | undefined,
  nowUt: number | undefined,
  capacity: number,
  held?: { caption: string },
  measured?: number,
  measuredNet?: number,
): ChargeOutlook | undefined {
  if (!run || run.notKnown !== undefined || nowUt === undefined) {
    return undefined;
  }
  const stored = run.storeAt?.(nowUt, ELECTRIC_CHARGE);
  if (stored === undefined || !Number.isFinite(stored)) return undefined;
  const mark = held ? { modelled: true, modelledCaption: held.caption } : {};
  const none = { secondsToEmpty: undefined, secondsToFull: undefined };
  const events = run.events ?? [];
  const outs = events.filter((e) => e.condition === OUT_OF_POWER);
  const same = capacity * SAME_WITHIN;
  if (stored <= same) {
    if (measured !== undefined && measured > same) return undefined;
    const since = outs.filter((e) => e.ut <= nowUt).at(-1);
    return {
      stored,
      runsOut: true,
      trend: {
        direction: "draining",
        ...none,
        atLimit: true,
        ...mark,
        ...(since ? { emptySinceUt: value("ut", since.ut) } : {}),
      },
    };
  }
  const now = value("ut", nowUt);
  const out = outs.find((e) => e.ut > nowUt);
  if (out) {
    return {
      stored,
      runsOut: true,
      trend: {
        direction: "draining",
        ...none,
        secondsToEmpty: Number(value("ut", out.ut).minus(now)),
        atLimit: false,
        ...mark,
      },
    };
  }
  /* A current report says how fast the store is moving; with none, the run's next second does. */
  const next = Math.min(nowUt + 1, run.endUt);
  const soon = run.storeAt?.(next, ELECTRIC_CHARGE);
  const net =
    measuredNet ??
    (soon === undefined || next <= nowUt
      ? 0
      : (soon - stored) / (next - nowUt));
  const level = readsAsNoFlow(net);
  const amount = measured ?? stored;
  const full =
    capacity - amount <= same ||
    (level && formatUnits(amount) === formatUnits(capacity));
  const ahead = { stored, runsOut: false };
  if (net < 0 && !level) {
    return {
      ...ahead,
      trend: { direction: "draining", ...none, atLimit: false, ...mark },
    };
  }
  if (full) {
    return {
      ...ahead,
      trend: { direction: "charging", ...none, atLimit: true, ...mark },
    };
  }
  const fills = events.find(
    (e) =>
      e.kind === "resource-full" &&
      e.resource === ELECTRIC_CHARGE &&
      e.ut > nowUt,
  );
  if (fills) {
    return {
      ...ahead,
      trend: {
        direction: "charging",
        ...none,
        secondsToFull: Number(value("ut", fills.ut).minus(now)),
        atLimit: false,
        ...mark,
      },
    };
  }
  return {
    ...ahead,
    trend: {
      direction: level ? "steady" : "charging",
      ...none,
      atLimit: false,
      ...mark,
    },
  };
}

/** A store measured at zero: draining with nothing left, with no rate to give. */
export const EMPTY_TREND: ChargeTrend = {
  direction: "draining",
  secondsToEmpty: undefined,
  secondsToFull: undefined,
  atLimit: true,
};
