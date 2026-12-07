import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import type { LiveRun } from "@ksp-gonogo/sitrep-sdk/spine";

/** The resource a craft's batteries hold, as the prediction names it. */
const ELECTRIC_CHARGE = "ElectricCharge";

/** The condition the prediction states when the craft's charge is gone. */
const OUT_OF_POWER = "out-of-power";

/** Two amounts of charge closer than this share of the capacity read as the same amount. */
const LEVEL_WITHIN = 1e-6;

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
 * runs out or fills, or which way it moves by the end of the run when it does
 * neither. Undefined while there is no run, the run does not cover that
 * instant, or no model in it keeps the craft's charge, so an absent prediction
 * is never drawn as a level store.
 */
export function chargeOutlook(
  run: LiveRun | undefined,
  nowUt: number | undefined,
  capacity: number,
  held?: { caption: string },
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
  const level = capacity * LEVEL_WITHIN;
  if (stored <= level) {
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
  const full = events.find(
    (e) =>
      e.kind === "resource-full" &&
      e.resource === ELECTRIC_CHARGE &&
      e.ut > nowUt,
  );
  if (full) {
    return {
      stored,
      runsOut: false,
      trend: {
        direction: "charging",
        ...none,
        secondsToFull: Number(value("ut", full.ut).minus(now)),
        atLimit: false,
        ...mark,
      },
    };
  }
  const atEnd = run.storeAt?.(run.endUt, ELECTRIC_CHARGE) ?? stored;
  const direction: ChargeTrendDirection =
    atEnd < stored - level
      ? "draining"
      : atEnd > stored + level || capacity - stored <= level
        ? "charging"
        : "steady";
  return {
    stored,
    runsOut: false,
    trend: {
      direction,
      ...none,
      atLimit: direction === "charging" && capacity - stored <= level,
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
