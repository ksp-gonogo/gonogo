import { useTelemetry } from "@ksp-gonogo/core";
import { useUtNow } from "@ksp-gonogo/sitrep-client";
import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import {
  liveRunForReading,
  useTelemetrySourceFor,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { derivedMarking } from "@ksp-gonogo/ui-kit";
import { type ChargeTrend, chargeOutlook, EMPTY_TREND } from "./chargeTrend";

/**
 * Where the stored charge is heading, as the live run predicts it from the
 * craft's own draws, generators and the light on its panels. While the read
 * behind the figures is held, the charge the run has now stands in for the
 * last report, and `heldSinceUt` says since when. With no run that keeps the
 * craft's charge there is no trend, except a store measured empty. A current
 * report with charge in it is never called empty on the run's word, and one
 * whose net flow is falling is never called filling or level. While a
 * mode such as planning answers the craft's parts, the figures are the mode's
 * and the live run's trend is not drawn beside them.
 */
export function useChargeOutlook({
  isCharge,
  storage,
  measuredNet,
}: Readonly<{
  isCharge: boolean;
  storage: { amount: number; maxAmount: number } | null;
  /** The net flow of charge the reports give, in units a second, or `undefined` while it is not known. */
  measuredNet: number | undefined;
}>): {
  trend: ChargeTrend | undefined;
  /** The stored charge the run has now, while the read behind the figures is held. */
  modelledStored: number | undefined;
  /** Whether the run has the charge gone or running out before it ends; undefined with no run to say. */
  runsOut: boolean | undefined;
  /** The UT of the last report received, while the read behind the figures is held. */
  heldSinceUt: Value<"ut"> | undefined;
  /** What the held mark on the report time says in words. */
  heldCaption: string | undefined;
  /** What the modelled mark on a carried-forward figure says in words. */
  modelledCaption: string | undefined;
  /** How long ago that report was, from the craft's present estimate; zero when the clock is behind it. */
  heldFor: Value<"s"> | undefined;
} {
  const partsReading = useTelemetry("vessel.parts");
  /* The live run's events are timed against the live clock, so they are drawn only beside figures read from the live game. */
  // gonogo:reads none
  const partsFrom = useTelemetrySourceFor("vessel.parts").store;
  // gonogo:reads none
  const live = useTelemetryStoreOptional();
  const nowSeconds = useUtNow();
  const nowUt = nowSeconds === undefined ? undefined : value("ut", nowSeconds);
  const heldSinceUt =
    partsReading.state === "held" ? partsReading.asOfUt : undefined;

  const heldCaption = derivedMarking(partsReading)?.caption;
  const modelledCaption = derivedMarking(partsReading, true)?.caption;
  const heldFor =
    heldSinceUt && nowUt ? nowUt.minus(heldSinceUt).max(0) : undefined;
  const marks = { heldSinceUt, heldFor, heldCaption, modelledCaption };
  if (!isCharge || !storage || storage.maxAmount <= 0) {
    return {
      trend: undefined,
      modelledStored: undefined,
      runsOut: undefined,
      ...marks,
    };
  }
  const held = heldSinceUt !== undefined;
  const outlook = chargeOutlook(
    partsFrom === live ? liveRunForReading() : undefined,
    nowSeconds,
    storage.maxAmount,
    held ? { caption: modelledCaption ?? "" } : undefined,
    held ? undefined : storage.amount,
    held ? undefined : measuredNet,
  );
  /* A store measured empty is a fact of the reading, whatever the run has. */
  const measuredEmpty = !held && storage.amount <= 0;
  return {
    trend: measuredEmpty ? EMPTY_TREND : outlook?.trend,
    modelledStored: held ? outlook?.stored : undefined,
    runsOut: measuredEmpty ? true : outlook?.runsOut,
    ...marks,
  };
}
