import { useFrameSelect, utNowOf } from "@ksp-gonogo/sitrep-client";
import { type Value, value } from "@ksp-gonogo/sitrep-sdk";
import { type LiveRun, liveRunForReading } from "@ksp-gonogo/sitrep-sdk/spine";

/** The id the prediction engine gives a part passing its skin or internal limit. */
const OVERHEAT = "overheat";

/** The first part the live run has passing its limit after now. */
export interface Overheat {
  /** The part that overheats, by its title, such as "Mk1 Command Pod". */
  part: string;
  /** How long from now until it does. */
  in: Value<"s">;
}

/** The live run's first overheat after `nowUt`, or `undefined` with no run, no clock or none ahead. */
export function nextOverheat(
  run: LiveRun | undefined,
  nowUt: number | undefined,
): Overheat | undefined {
  if (!run || run.notKnown !== undefined || nowUt === undefined)
    return undefined;
  const next = (run.events ?? []).find(
    (e) => e.condition === OVERHEAT && e.ut >= nowUt,
  );
  if (!next || next.subject === undefined) return undefined;
  return {
    part: next.subject,
    in: value("ut", next.ut).minus(value("ut", nowUt)),
  };
}

/** The live run's first predicted overheat ahead of the craft's present. */
export function useOverheat(): Overheat | undefined {
  /* The run is asked for on every frame, which keeps it flown, and the clock is followed only while the run has an overheat to count down to. */
  const utNow = useFrameSelect((clock) =>
    predictsOverheat(liveRunForReading()) ? utNowOf(clock) : undefined,
  );
  return nextOverheat(liveRunForReading(), utNow);
}

/** Whether the run has any part passing its limit, at any time. */
function predictsOverheat(run: LiveRun | undefined): boolean {
  if (!run || run.notKnown !== undefined) return false;
  return (run.events ?? []).some((e) => e.condition === OVERHEAT);
}
