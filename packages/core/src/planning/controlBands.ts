import type { FramedRun } from "@ksp-gonogo/prediction";
import {
  type ModeBand,
  type PredictionControlRule,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { quantityScale, writeQuantity } from "@ksp-gonogo/ui-kit";

/** What a band says of the throttle after its state: a hold first, since a rule that holds it holds it whatever else it sets. */
const throttleWords = (
  rule: PredictionControlRule | undefined,
  words: PredictionControlRule["words"],
): string =>
  rule?.throttleHeld && words.throttleHeld
    ? `, ${words.throttleHeld}`
    : rule?.fullOrCutThrottle && !rule.throttleHeld && words.fullOrCut
      ? `, ${words.fullOrCut}`
      : "";

/**
 * The Timeline's bands for the stretches of a run a control rule finds the
 * craft not controlled: each reads the rule's own words for the state and the
 * cause, with the craft's mass and the most mass the working units control
 * written in tonnes where the cause asks for them. Every such stretch is
 * `no-go`, one where the craft can still move forward and reverse included,
 * since nothing steers or rolls it. A band whose rule is no longer given is
 * left out.
 */
export function controlBands(
  run: FramedRun,
  baseUt: number,
  rules: readonly PredictionControlRule[],
): ModeBand[] {
  const byId = new Map(rules.map((r) => [r.id, r]));
  return (run.controlBands ?? []).flatMap((band) => {
    const words = byId.get(band.rule)?.words;
    if (!words || band.to <= band.from) return [];
    const cause =
      band.cause === "over-limit"
        ? words.overLimit
        : band.cause === "no-units"
          ? words.noUnits
          : band.cause === "out-of-range"
            ? words.outOfRange
            : (words.unpowered ?? words.noUnits);
    /* The mass and the limit are compared, so both are written in the unit the larger one reads best in. */
    const { rung } = quantityScale({
      magnitude: Math.max(band.mass, band.limit),
      unit: "t",
    });
    const tonnes = (t: number) =>
      writeQuantity(value("t", t), { decimals: 1, format: rung });
    return [
      {
        startUt: baseUt + band.from,
        endUt: baseUt + band.to,
        label: `${band.state === "locked" ? words.locked : words.axialOnly}${throttleWords(
          byId.get(band.rule),
          words,
        )}: ${cause
          .replaceAll("{mass}", tonnes(band.mass))
          .replaceAll("{limit}", tonnes(band.limit))}`,
        tone: "no-go" as const,
      },
    ];
  });
}

/**
 * The band a run ended on, or `undefined` for one that did not end on a band.
 * A run that stopped with a reason while a band was still open ended on it.
 */
export function runStoppedBy(
  run: FramedRun,
  baseUt: number,
  shown: readonly ModeBand[],
): ModeBand | undefined {
  return run.error === undefined
    ? undefined
    : shown.find((b) => b.endUt >= baseUt + run.outcome.t - 1e-6);
}
