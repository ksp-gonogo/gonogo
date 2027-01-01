import type { Reading, Value } from "@ksp-gonogo/sitrep-sdk";
import { formatDuration, fullDurationWords } from "./formatDuration";
import { HeldFigure } from "./HeldMark";
import { NULL_DISPLAY } from "./NullValue";
import {
  figureAttributes,
  MODELLED_TO_SCET,
  modelledBeyondReceived,
  resolveCurrency,
} from "./readingCurrency";
import { SpokenAs, writtenSign } from "./SpokenAs";
import { standsApart, writtenAs } from "./standsApart";
import { Tooltip } from "./Tooltip";
import { useMarkedApart } from "./useMarkedApart";

/**
 * Props for {@link Countdown}.
 * Useful for giving the clock the duration it shows the operator. Used by
 * {@link Countdown}.
 *
 * @category MissionDate
 */
export interface CountdownProps {
  /**
   * A duration in seconds: how long until, or how long since. A bare number is
   * accepted for client-computed durations.
   *
   * Not `Value<"ut">`: an instant is a type error here. Subtract the instant
   * the screen is showing, from `useViewUt`, to turn an instant into a
   * duration.
   */
  value: Value<"s"> | Reading<Value<"s">> | number | null | undefined;
  /**
   * Prefix the launch-clock sign: `T−` counting down to the event, `T+` once
   * it has passed. Off by default: a "how long until" readout is not a clock.
   */
  clock?: boolean;
  /**
   * Count the last second in milliseconds rather than showing `0s`, for a cue
   * the operator acts on, where `0s` for a whole second reads as stopped. Off by
   * default, where it would be false precision.
   */
  precise?: boolean;
}

/**
 * A duration drawn as a clock: `1m 20s`, or `T−1m 20s` on a launch clock.
 * Useful for showing the time left until an event. Used by
 * {@link InFlightList} for each command's arrival. A `Value<"s">` has three
 * renderers, chosen by what the value is:
 *
 * - {@link Unit} for a magnitude: a burn lasting 90 seconds
 * - `Countdown` for a clock, with the opt-in `T−` / `T+` prefix and
 *   sub-second precision for a cue that would otherwise sit at `0s`
 * - {@link MissionDate} for an instant: a UT is not a length of time
 *
 * Handed a `Reading`, a countdown draws the model's reckoning where there is
 * one, so it keeps advancing while a model carries it, and freezes on the last
 * observation, with the held mark, otherwise. {@link Unit} does this only when
 * given `reckoned`. A current reading whose model reaches past the newest data
 * received draws the model's figure alone with the modelled mark, in the place
 * of the observation, so a countdown is always one figure wide. The mark comes
 * on when the two figures differ at the precision drawn, and goes off once they
 * have read the same for five seconds without a break, or at once when there is
 * no model. A model that states `null` is no model, and the observation is drawn
 * alone. A `null` observation beside a model's figure draws the model's figure.
 * An absent value renders {@link NULL_DISPLAY}.
 *
 * @category MissionDate
 */
export function Countdown({
  value,
  clock = false,
  precise = false,
}: CountdownProps) {
  // A bare number never carries currency, so it is split off before the resolver.
  const carried = typeof value === "number" ? undefined : value;
  const seconds = (duration: Value<"s"> | number) =>
    typeof duration === "number" ? duration : duration.magnitude;
  const format = (duration: Value<"s"> | number) =>
    formatDuration(seconds(duration), {
      ms: precise,
      sign: clock,
    });
  const reading = carried != null && "state" in carried ? carried : undefined;
  /*
   * A delay reading is taken from a topic field, whose type drops `null`, yet it
   * holds `null` where there is no route to state a delay for.
   */
  const observed: Value<"s"> | null | undefined = reading?.value;
  const modelled = modelledBeyondReceived(reading);
  const markedApart = useMarkedApart(
    observed === undefined || modelled == null
      ? undefined
      : standsApart(observed, modelled, writtenAs(format)),
  );
  if (observed !== undefined && modelled != null) {
    const received = observed === null ? null : format(observed);
    if (received !== null && !markedApart) return <>{received}</>;
    return (
      <HeldFigure
        data-held=""
        kind="modelled"
        caption={
          received === null
            ? MODELLED_TO_SCET
            : `${MODELLED_TO_SCET}, last received ${received}`
        }
      >
        {format(modelled)}
      </HeldFigure>
    );
  }
  const currency = resolveCurrency(carried, { drawsReckoning: true });
  const { shown, held, mark, caption } = currency;
  const drawn = typeof value === "number" ? value : shown;
  if (drawn === undefined || drawn === null) return NULL_DISPLAY;
  const text = format(drawn);
  const figure = figureAttributes({ ...currency, shown: drawn });
  if (!held) {
    const whole = fullDurationWords(seconds(drawn));
    const figureText = <span data-figure={figure["data-figure"]}>{text}</span>;
    /* Written as its largest unit and the one below it, so the pointer's tip and what a screen reader reads carry it whole. */
    return whole === undefined ? (
      figureText
    ) : (
      <Tooltip text={whole} announce={false}>
        <span>
          <SpokenAs words={`${writtenSign(text)}${whole}`}>
            {figureText}
          </SpokenAs>
        </span>
      </Tooltip>
    );
  }
  return (
    <HeldFigure {...figure} kind={mark ?? "held"} caption={caption}>
      {text}
    </HeldFigure>
  );
}
