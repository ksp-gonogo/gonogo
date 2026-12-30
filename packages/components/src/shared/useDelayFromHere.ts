import { type Reading, type Value, value } from "@ksp-gonogo/sitrep-sdk";
import {
  CENTRE_DELAY_TOPIC,
  readCentreDelays,
  useObservedVantage,
  useOwnCraftVantage,
  useSelectedVantage,
  useStream,
} from "@ksp-gonogo/sitrep-sdk/spine";

/**
 * The one-way delay to the craft from where this screen stands, in seconds, where
 * that is not home's `comms.delay`: zero aboard the craft, and a command centre's
 * own figure where it has one. Undefined where home's figure is the answer.
 */
export function useDelayFromHere(): number | undefined {
  const aboard = useOwnCraftVantage();
  const selected = useSelectedVantage();
  const observed = useObservedVantage();
  const rows = useStream(CENTRE_DELAY_TOPIC);
  const centres = readCentreDelays(
    rows.state === "observed" || rows.state === "held" ? rows.value : undefined,
  );
  if (aboard) return 0;
  const vantage = selected ?? observed;
  if (vantage === undefined) return undefined;
  return centres?.get(vantage);
}

/** `home`, a reading of home's delay, carrying the figure from where this screen stands where that differs. */
export function figureFromHere<R extends Reading<Value<"s"> | null>>(
  home: R,
  here: number | undefined,
): R {
  if (here === undefined) return home;
  if (home.state !== "observed" && home.state !== "held") return home;
  return { ...home, value: value("s", here) };
}
