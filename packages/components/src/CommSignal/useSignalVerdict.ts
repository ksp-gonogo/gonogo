import { useTelemetry } from "@ksp-gonogo/core";
import {
  CONTROL_STATE_NAMES,
  type CommsMeasuredPath,
  type ControlStateName,
  collapseControlStateLevel,
  enumNameOf,
  type TinyEssential,
  type TinyEssentialMark,
  type TinyEssentialTone,
  type Value,
} from "@ksp-gonogo/sitrep-sdk";
import type { ReckoningMarking } from "@ksp-gonogo/ui-kit";
import { writeQuantity } from "@ksp-gonogo/ui-kit";
import { isSilent, loadMarking, standingValue } from "../shared/standing";
import { isReplayOverLiveLink, isStreamLost } from "./badge";
import {
  type ControlDescription,
  describeControl,
  describeQuantity,
  signalBarCount,
} from "./signalVerdict";
import type { Tone } from "./tones";

export interface SignalVerdict {
  connected: boolean | undefined;
  /** The link state stopped arriving, so every verdict below is withheld. */
  noSignal: boolean;
  /** The readings are held because the connection to the game dropped, which says nothing of the craft's own link. */
  streamLost: boolean;
  /** Nothing about the link has arrived yet. */
  nothingHasArrived: boolean;
  /** `comms.delay` arrived saying no path to any command centre can be measured. That is an answer about the craft, so nothing is awaited. */
  noRoute: boolean;
  /** Signal strength as a 0 to 1 fraction, where one is current and positive. */
  pct: number | null;
  bars: number | null;
  control: ControlDescription;
  /** What the strength measures where the headline figure does not say, as the elected comms backend declares it, or null. */
  quantity: string | null;
  /** The observed strength reading, or null wherever `pct` is. */
  strengthReading: TinyEssential["value"];
  /** How the strength is marked, or null where it is the measured worth of the active route. Only a figure worked out for that route is marked. */
  strengthMark: TinyEssentialMark | null;
  /** The held mark for a strength that stands through a scene load, or null while it is current. */
  strengthHeld: ReckoningMarking | null;
  /**
   * The headline figure is still to come: this command centre has not been sent
   * a strength for the active route, and the craft's own figure is not drawn in
   * its place.
   */
  strengthAwaited: boolean;
  /** A sentence for the headline's tooltip: the craft's own figure while the active route's is awaited, or what a figure measured on another route is. Null where there is nothing to add. */
  strengthTip: string | null;
}

/** What the modelled mark on the strength means, on hover and in the spoken name. */
export const MODELLED_STRENGTH =
  "Worked out for the active route, not measured";

/** What the craft's own figure is, offered on the headline's tooltip while this command centre has not been sent a strength for the active route. */
export function craftFigureCaption(
  figure: Value<"ratio">,
  quantity: string | null,
): string {
  const named = quantity === null ? "" : ` (${quantity.toLowerCase()})`;
  return `The craft's own radio reports ${writeQuantity(figure, { as: "%", decimals: 0 })}${named}, on the route it was using. The strength of the active route has not arrived yet`;
}

/** The stops' names in order, which is all the route's wording reads of a measured path. */
interface MeasuredPath {
  nodes: ReadonlyArray<Pick<CommsMeasuredPath["nodes"][number], "displayName">>;
}

/** The route in words, from the first stop after the vessel to the last: "via Relay A to KSC", or "direct to KSC" for one hop. Undefined where the path names no stop. */
export function measuredRoute(
  path: MeasuredPath | null | undefined,
): string | undefined {
  const stops = (path?.nodes ?? [])
    .slice(1)
    .map((node) => node.displayName.trim())
    .filter((name) => name.length > 0);
  const end = stops.pop();
  if (end === undefined) return undefined;
  return stops.length === 0
    ? `direct to ${end}`
    : `via ${stops.join(", ")} to ${end}`;
}

/**
 * What the mark means on a strength the craft's radio measured on a route other
 * than the active route, naming that path where the stream says
 * which it was.
 */
export function otherPathStrength(path?: MeasuredPath | null): string {
  const route = measuredRoute(path);
  return route === undefined
    ? "Measured by the craft's radio on a route other than the active route"
    : `Measured ${route}, a route other than the active route`;
}

function strengthMarkOf(
  told: { modelled: boolean } | undefined,
): TinyEssentialMark | null {
  if (told?.modelled === true)
    return { kind: "modelled", caption: MODELLED_STRENGTH };
  return null;
}

/** The link verdict the body and the tiny essentials both draw. */
export function useSignalVerdict(): SignalVerdict {
  // A held "connected: true" from before a gap is the most misleading thing this widget could draw: silence is evidence about a link. A scene load is not silence, so the last word stands through one.
  const linkReading = useTelemetry("comms.link");
  const commsReading = useTelemetry("vessel.comms");
  const connected =
    linkReading.state === "observed" ||
    (linkReading.state === "held" && linkReading.grade === "loading")
      ? (linkReading.value.connected ?? undefined)
      : undefined;
  // The strength sent to this command centre for the active route. The craft's own figure is of whatever path the game had it on, so it is never drawn in its place.
  const signalReading = useTelemetry("comms.signal");
  const told = standingValue(signalReading);
  const strength = told?.strength;
  const craftStrength = standingValue(commsReading)?.signalStrength;
  const replaying = isReplayOverLiveLink(linkReading, commsReading);
  const noSignal =
    isSilent(linkReading) || (isSilent(commsReading) && !replaying);
  const streamLost = isStreamLost(linkReading) || isStreamLost(commsReading);
  /*
   * Kept through a held reading because a pill that blanked between frames would
   * read as a control loss; `noSignal` withholds it on screen. A replayed
   * recording is left out, since the control state it holds is from the time of
   * the recording and the link is up now.
   */
  const commsHeld =
    !replaying &&
    (commsReading.state === "observed" || commsReading.state === "held")
      ? commsReading.value
      : undefined;
  const controlState =
    commsHeld === undefined
      ? undefined
      : collapseControlStateLevel(commsHeld.controlState);
  const controlStateName = enumNameOf<ControlStateName>(
    CONTROL_STATE_NAMES,
    commsHeld?.controlState,
  );

  const raw = strength?.magnitude;
  const strengthValid =
    typeof raw === "number" && Number.isFinite(raw) && raw > 0;
  const pct = strengthValid ? Math.max(0, Math.min(1, raw)) : null;
  const craftFigure =
    craftStrength?.greaterThan(0) === true ? craftStrength : null;
  const nothingHasArrived =
    connected === undefined &&
    strength === undefined &&
    craftStrength === undefined &&
    controlState === undefined;
  const strengthAwaited = told === undefined;
  const delayReading = useTelemetry("comms.delay");
  const noRoute =
    delayReading.state === "observed" &&
    delayReading.value.oneWaySeconds === null;
  return {
    connected,
    noSignal,
    streamLost,
    nothingHasArrived,
    noRoute,
    pct,
    bars: signalBarCount({
      noSignal,
      connected,
      pct,
      controlState,
      controlBars: !strengthAwaited,
    }),
    control: describeControl(controlStateName, controlState),
    // The quantity is the sent strength's; with none sent there is no figure to describe.
    quantity: told === undefined ? null : describeQuantity(told.quantity),
    strengthReading:
      pct === null || told === undefined ? null : signalReading.strength,
    strengthMark: pct === null ? null : strengthMarkOf(told),
    strengthHeld: pct === null ? null : loadMarking(signalReading),
    strengthAwaited,
    strengthTip:
      told === undefined
        ? craftFigure === null
          ? null
          : craftFigureCaption(
              craftFigure,
              describeQuantity(commsHeld?.signalQuantity),
            )
        : pct !== null && told.otherPath === true
          ? otherPathStrength(told.measuredPath)
          : null,
  };
}

const ESSENTIAL_TONE: Record<Tone, TinyEssentialTone> = {
  ok: "go",
  warn: "warn",
  lost: "nogo",
  neutral: "neutral",
};

/** The signal figure with its bars, which is all a tiny tile has room for; a lost link says LOS beside the bars, as the body's headline does. */
export function useCommSignalEssentials(): readonly TinyEssential[] {
  const {
    connected,
    noSignal,
    noRoute,
    bars,
    control,
    strengthReading,
    strengthMark,
  } = useSignalVerdict();
  const level = { lit: bars, of: 4 };
  if (noRoute && connected === undefined) {
    return [{ label: "Signal", word: "LOS", level, tone: "nogo" }];
  }
  if (noSignal) {
    return [{ label: "Signal", value: null, level, tone: "neutral" }];
  }
  if (connected === false) {
    return [{ label: "Signal", word: "LOS", level, tone: "nogo" }];
  }
  return [
    {
      label: "Signal",
      value: strengthReading,
      mark: strengthMark ?? undefined,
      level,
      tone: ESSENTIAL_TONE[control.tone],
    },
  ];
}
