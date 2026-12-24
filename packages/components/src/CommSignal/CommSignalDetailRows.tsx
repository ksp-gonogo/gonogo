import {
  type CommSignalLinkRateEntry,
  delayVisibility,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  heldMarking,
  NULL_DISPLAY,
  type ReckoningMarking,
  Text,
  Unit,
} from "@ksp-gonogo/ui-kit";
import { MarkedCountdown } from "./MarkedCountdown";
import type { ControlDescription } from "./signalVerdict";
import { CAPTION_LABEL_STYLE, TONE_TEXT_COLOR } from "./tones";

/** Control state / signal delay rows, shared by the landscape and portrait grids. */
export function CommSignalDetailRows({
  control,
  delay,
  delayMarking = null,
  linkUp,
  noSignal,
  quantity,
  linkRate,
}: {
  control: ControlDescription;
  delay: Value<"s"> | null | undefined;
  /** The held mark for a delay that stands through a scene load. */
  delayMarking?: ReckoningMarking | null;
  /** False when the link is reported down. The delay is the figure for a working link, so it is not drawn for one reading down. */
  linkUp: boolean;
  /** Withholds the control row, which is read off the held `vessel.comms`. */
  noSignal?: boolean;
  /** What the strength measures; the row is left out where the headline figure already says it. */
  quantity?: string | null;
  /** The contributed data rate and target; the rows are withheld with the control row, and when none is contributed. */
  linkRate?: CommSignalLinkRateEntry;
}) {
  return (
    <>
      {quantity != null && !noSignal && (
        <>
          <Text level="muted" size="xs" style={CAPTION_LABEL_STYLE}>
            Strength
          </Text>
          <Text size="sm">{quantity}</Text>
        </>
      )}
      <Text level="muted" size="xs" style={CAPTION_LABEL_STYLE}>
        Control
      </Text>
      <Text
        size="sm"
        style={{
          color: noSignal ? undefined : TONE_TEXT_COLOR[control.tone],
        }}
      >
        {noSignal ? NULL_DISPLAY : control.label}
      </Text>
      {linkUp && delayVisibility(delay) !== "hidden" && (
        <>
          <Text level="muted" size="xs" style={CAPTION_LABEL_STYLE}>
            Delay
          </Text>
          <Text size="sm">
            {delay == null ? (
              NULL_DISPLAY
            ) : (
              <MarkedCountdown value={delay} marking={delayMarking} />
            )}
          </Text>
        </>
      )}
      {linkRate !== undefined && !noSignal && (
        <>
          <Text level="muted" size="xs" style={CAPTION_LABEL_STYLE}>
            Data rate
          </Text>
          <Text size="sm">
            <Unit
              value={value("bit/s", linkRate.bitsPerSec)}
              marked={heldMarking(linkRate.held)}
            />
          </Text>
          {linkRate.target !== undefined && (
            <>
              <Text level="muted" size="xs" style={CAPTION_LABEL_STYLE}>
                Target
              </Text>
              <Text size="sm">{linkRate.target}</Text>
            </>
          )}
        </>
      )}
    </>
  );
}
