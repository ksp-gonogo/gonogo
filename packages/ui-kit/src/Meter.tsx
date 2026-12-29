import {
  type BandKind,
  bandIn,
  isStaticValue,
  type Reading,
  type Tone,
  type Value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  type HTMLAttributes,
  type ReactNode,
  useLayoutEffect,
  useRef,
} from "react";
import styled, { css } from "styled-components";
import { BarTrack } from "./BarTrack";
import {
  HeldFigure,
  HeldHost,
  MARK_GAP,
  ReckoningMark,
  WIDEST_FILLED_MARK,
  WIDEST_MARK,
} from "./HeldMark";
import { magnitudeOr } from "./magnitude";
import { NullValue } from "./NullValue";
import { resolveCurrency, type UnitValue } from "./readingCurrency";
import { placedOnScale, standsApart } from "./standsApart";
import { Unit } from "./Unit";
import { UnitSharedFormat, useSharedFormat } from "./UnitSharedFormat";
import {
  type FormatQuantityOptions,
  type FormatsFor,
  speakQuantity,
} from "./units";
import { useMarkedApart } from "./useMarkedApart";

/**
 * Where a meter's label and figure sit relative to its bar. Useful for choosing
 * a single readout or a column of meters the operator reads down. The `layout`
 * prop of {@link Meter} takes it.
 *
 * - `stacked`: the label and the figure on a line, the bar beneath them. The
 *   default, for a meter that is a readout in its own right
 * - `row`: label, bar and figure on one line, for a list of meters read down a
 *   column. Where the line runs out of room the figure, then the bar, wraps
 *   rather than being clipped. Inside a `MeterStack` every row lines up
 *
 * @category Meter
 */
export type MeterLayout = "stacked" | "row";

interface MeterCommonProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  /**
   * A small control drawn beside the figure in the `row` layout, on the line it
   * already occupies. Useful for offering an action on what the meter shows
   * without giving the row more height. Ignored by the other layouts.
   */
  rowAction?: ReactNode;
  /** Short label shown above the bar and used as the meter's accessible name. */
  label: string;
  /**
   * Semantic colour of the fill. Ignored when `fillColor` is set.
   *
   * @defaultValue `"neutral"`
   */
  tone?: Tone;
  /**
   * Arbitrary CSS colour for the fill, such as a resource's own from
   * {@link resourceColor}, for meters whose fill carries an identity rather than
   * a status. Wins over `tone` for the fill colour only.
   */
  fillColor?: string;
  /**
   * Text shown on the right of the header (e.g. "5.0 rad/h"). Defaults to the
   * figure, drawn through `<Unit>`. Also the `aria-valuetext`, so it stays a
   * plain string; pass `valueLabelNode` alongside it for visible markup.
   */
  valueLabel?: string;
  /**
   * Visual override for the header's value display. `aria-valuetext` still
   * reads `valueLabel`, so pass both: this for the eye, `valueLabel` for the
   * accessibility tree.
   */
  valueLabelNode?: ReactNode;
  /**
   * Where the label and figure sit relative to the bar. See {@link MeterLayout}.
   *
   * @defaultValue `"stacked"`
   */
  layout?: MeterLayout;
  /**
   * Draw the bar alone: no label or figure above it, as for a bar under a
   * heading that already says what it is. The label stays as the accessible
   * name and the figure as the spoken value. With no figure to draw the meter
   * renders nothing at all. Add `statement` to keep the figure, under the bar.
   */
  hideLabel?: boolean;
  /**
   * Let a label too long for the line wrap onto further lines instead of being
   * cut with an ellipsis. Opt-in, default `false`; for a meter whose name an
   * operator has to read whole, such as one named after an experiment.
   */
  wrapLabel?: boolean;
  /**
   * Keep the figure, `120 / 400 kg`, on a line under a bar drawn alone with
   * `hideLabel`. A capacity can change (a tank is staged away, a queue grows),
   * and the statement says how much of how much where the bar alone says only
   * how full. A headed meter already writes it in its head, so this changes
   * nothing there.
   */
  statement?: boolean;
}

/**
 * The props of {@link Meter}. Useful for showing the operator how full a
 * resource or dose is. Taken by {@link Meter}.
 *
 * @category Meter
 */
export interface MeterProps<UnitSymbol extends string = string>
  extends MeterCommonProps {
  /**
   * How much there is. Without a `capacity` it must already be a fraction, in
   * `ratio`. A {@link Reading} is accepted.
   *
   * `null`, or a reading with no value, draws a dash and an empty track, so
   * there is no need to check for a missing value first.
   */
  value: UnitValue<UnitSymbol> | null;
  /**
   * The whole that `value` is a fraction of, in the same unit. A
   * {@link Reading} is accepted. `null` is a capacity that could not be read,
   * and draws a dash.
   */
  capacity?: UnitValue<UnitSymbol> | null;
  /**
   * Fixes the unit `value` and `capacity` are written in. Rarely needed: by
   * default the two share one unit, chosen by magnitude.
   */
  format?: FormatsFor<UnitSymbol>;
  /**
   * Draw a reading's modelled figure where the model has one, marked modelled
   * wherever it is not a reading of now, as `<Unit reckoned>` does: the bar
   * fills to the model's figure and the head writes it. Useful for showing the
   * operator where a figure stands while its telemetry is held, such as through
   * a blackout. Without it the bar and figure are the observation only.
   */
  reckoned?: boolean;
}

/**
 * A labelled bar showing how full something is: a dose, a resource level, a
 * charge. The value is always written beside the bar, so colour never
 * carries meaning alone. Useful for showing the operator how much of a
 * vessel's resource is left. Used by the part tooltips of the vessel schematic and by
 * {@link MeterStack}.
 *
 * Pass `value` alone when it is already a fraction, in `ratio`, or `value` and
 * `capacity` in the same unit for an amount out of a whole.
 *
 * ## Missing and held values
 *
 * With no number to show, the meter draws a dash and an empty track, never a
 * 0% bar. Given a {@link Reading}, a held value is marked as held, and a held
 * capacity hatches the unfilled part of the track.
 *
 * ## Bands
 *
 * Where a reading carries an {@link UncertaintyBand} (the range around its
 * figure that its forward model, see {@link TopicReckoning}, gives as where
 * the true value lies), the meter draws
 * a tick at each end of it on the track: two marks, never a shaded interval.
 * The bar still shows the observed value, and the ticks sit where the model
 * puts the value now. A band on the capacity is ticked near the track's end, as a
 * fraction of the capacity drawn. A band in a different unit from the value or
 * capacity it belongs to draws nothing.
 *
 * @example A fraction on its own, which must be a `ratio`
 * ```tsx
 * import { value } from "@ksp-gonogo/sitrep-sdk";
 * import { Meter } from "@ksp-gonogo/ui-kit";
 *
 * <Meter label="Shielding" value={value("ratio", 0.72)} tone="go" />
 * ```
 *
 * @example An amount out of a capacity in the same unit
 * ```tsx
 * <Meter label="Ore" value={value("kg", 120)} capacity={value("kg", 400)} />
 * ```
 *
 * @example A bar alone with its statement under it, as work advances toward a total that can move
 * ```tsx
 * <Meter
 *   hideLabel
 *   statement
 *   label="Nodes researched"
 *   value={value("count", 3)}
 *   capacity={value("count", 8)}
 * />
 * ```
 *
 * @example Row meters in a stack, sharing columns so every bar lines up
 * ```tsx
 * import { value } from "@ksp-gonogo/sitrep-sdk";
 * import { Meter, MeterStack } from "@ksp-gonogo/ui-kit";
 *
 * <MeterStack>
 *   <Meter label="LF" layout="row" value={value("units", 320)} capacity={value("units", 400)} />
 *   <Meter label="Ox" layout="row" value={value("units", 391)} capacity={value("units", 489)} />
 * </MeterStack>
 * ```
 *
 * @category Meter
 * @categoryDescription Meter
 * Bars for a value against its range: meters and stacks of them, level bars,
 * diverging bars, and the meters contributed to a widget.
 */
export function Meter<UnitSymbol extends string = string>({
  label,
  value,
  capacity,
  format,
  tone = "neutral",
  fillColor,
  valueLabel,
  valueLabelNode,
  layout = "stacked",
  hideLabel = false,
  wrapLabel = false,
  statement = false,
  reckoned = false,
  ...rest
}: MeterProps<UnitSymbol>) {
  const shown = unwrap(value, reckoned);
  const held = unwrap(capacity, reckoned);
  const fraction = fillFraction(
    shown.figure,
    capacity === undefined ? undefined : held.figure,
  );
  const onTrack =
    fraction !== null && Number.isFinite(fraction) ? fraction : null;
  const clamped = Math.min(1, Math.max(0, onTrack ?? 0));
  const endBounds = useBoundsApart(
    1,
    onTrack === null ? null : boundsOn(held.reading, held.figure, held.figure),
  );
  // A pair's value is compared as a share of its capacity, in `MeterPairBar`.
  const bounds = useBoundsApart(
    clamped,
    onTrack === null || capacity !== undefined
      ? null
      : boundsOn(shown.reading, shown.figure, null),
  );
  if (onTrack === null) {
    // Absence, not a zero bar.
    if (hideLabel) return null;
    return (
      <MeterFrame
        layout={layout}
        label={label}
        wrapLabel={wrapLabel}
        display={<NullValue />}
        {...rest}
      >
        {/* Decorative: the label and placeholder are the whole accessible content. */}
        <BarTrack percent={null} tone={tone} aria-hidden="true" />
      </MeterFrame>
    );
  }
  const bar = {
    label,
    layout,
    hideLabel,
    wrapLabel,
    statement,
    pct: Math.round(clamped * 100),
    tone,
    fillColor,
    // A held capacity marks the track: the axis aged, not the reading on it.
    trackHeld: held.reading?.state === "held" && !isStaticValue(held.figure),
    fillHeld: shown.reading?.state === "held" && !isStaticValue(shown.figure),
    ...rest,
  };
  if (capacity !== undefined) {
    // The scope encloses the whole bar, since `aria-valuetext` on the track is written at the settled rung.
    return (
      <UnitSharedFormat of={shown.figure?.unit} format={format}>
        <MeterPairBar
          {...bar}
          value={value}
          capacity={capacity}
          shown={shown}
          held={held}
          reckoned={reckoned}
          endBounds={endBounds}
          at={clamped}
          valueLabel={valueLabel}
          valueLabelNode={valueLabelNode}
        />
      </UnitSharedFormat>
    );
  }
  /*
   * No capacity, so the figure is the fraction and `<Unit>` draws it as it
   * arrived. The visible form is a node; `aria-valuetext` is a string from
   * `speakQuantity`, so it never announces "72 percent-sign".
   */
  return (
    <MeterBar
      {...bar}
      bounds={bounds}
      endBounds={endBounds}
      display={
        valueLabelNode ??
        (valueLabel === undefined ? (
          <Unit value={value} format={format} reckoned={reckoned} />
        ) : (
          <HeldLabel caption={heldCaption(value, reckoned)}>
            {valueLabel}
          </HeldLabel>
        ))
      }
      spoken={withBands(
        valueLabel === undefined
          ? speakQuantity(shown.figure, { format })
          : sayCaption(valueLabel, heldCaption(value, reckoned)),
        bounds,
        endBounds,
      )}
    />
  );
}

/** What a held reading's mark means in words, or null where the figure is current. */
function heldCaption<UnitSymbol extends string>(
  input: UnitValue<UnitSymbol> | null | undefined,
  reckoned = false,
): string | null {
  const { held, caption } = resolveCurrency(input ?? null, {
    drawsReckoning: reckoned,
  });
  return held ? caption : null;
}

/** A caller's own words for the figure, with the held reading's words after them. */
function sayCaption(label: string, caption: string | null): string {
  return caption === null ? label : `${label}, ${caption}`;
}

/**
 * A caller's own string label for the figure, carrying the same held mark and
 * words `<Unit>` would have drawn, so a held meter always looks held. A
 * `valueLabelNode` is drawn as given: it holds its own `<Unit>`s, which mark
 * themselves.
 */
function HeldLabel({
  caption,
  children,
}: {
  caption: string | null;
  children: ReactNode;
}) {
  if (caption === null) return <>{children}</>;
  return <HeldFigure caption={caption}>{children}</HeldFigure>;
}

/** One half of a meter, split into the figure and the reading it came in. */
interface Half<UnitSymbol extends string> {
  figure: Value<UnitSymbol> | null;
  reading: Reading<Value<UnitSymbol>> | null;
}

/**
 * The figure to draw, and the reading it came in where it came in one. The
 * discriminator is guarded on the runtime shape, since `in` throws on a
 * primitive and untyped JavaScript can pass one. With `reckoned` the figure is
 * the model's where the reading carries one.
 */
function unwrap<UnitSymbol extends string>(
  input: UnitValue<UnitSymbol> | null | undefined,
  reckoned: boolean,
): Half<UnitSymbol> {
  if (typeof input !== "object" || input === null || !("state" in input)) {
    return { figure: input ?? null, reading: null };
  }
  const figure = reckoned
    ? resolveCurrency(input, { drawsReckoning: true }).shown
    : input.value;
  return { figure: figure ?? null, reading: input };
}

/**
 * The bar's fill, as the 0..1 a track is drawn from. `dividedBy` makes the two
 * halves the same kind, so the quotient is dimensionless. A capacity of zero is
 * no tank at all, so it yields `null`.
 */
function fillFraction<UnitSymbol extends string>(
  figure: Value<UnitSymbol> | null,
  capacity: Value<UnitSymbol> | null | undefined,
): number | null {
  if (figure === null || capacity === null) return null;
  if (capacity !== undefined && !capacity.isPositive()) return null;
  const drawn = capacity === undefined ? figure : figure.dividedBy(capacity);
  return drawn.magnitude;
}

/**
 * Where a band's two ends sit on the 0..1 track, and what they claim. The ends
 * are also kept as the bare quantities they arrived as, because the spoken
 * sentence names them in the value's own unit.
 */
interface MeterBounds {
  lo: number;
  hi: number;
  kind: BandKind;
  /** The low end as it arrived, for the sentence. */
  loSaid: { magnitude: number; unit: string };
  /** The high end as it arrived. */
  hiSaid: { magnitude: number; unit: string };
}

/**
 * The band this reading offers about its own figure, placed on the track.
 * `over` is what the two ends are divided by; `null` says the figure is already
 * a fraction. A divisor of zero places nothing.
 */
function boundsOn<UnitSymbol extends string>(
  reading: Reading<Value<UnitSymbol>> | null,
  figure: Value<UnitSymbol> | null,
  over: Value<UnitSymbol> | null,
): MeterBounds | null {
  if (reading === null || reading.reckoning.status !== "available") return null;
  if (figure === null) return null;
  const band = bandIn(reading.reckoning.band, figure.unit);
  if (!band) return null;
  const said = { loSaid: band.lo, hiSaid: band.hi, kind: band.kind };
  if (over === null) {
    return {
      lo: magnitudeOr(band.lo, 0),
      hi: magnitudeOr(band.hi, 0),
      ...said,
    };
  }
  if (!over.isPositive()) return null;
  return {
    lo: magnitudeOr(band.lo.dividedBy(over), 0),
    hi: magnitudeOr(band.hi.dividedBy(over), 0),
    ...said,
  };
}

/**
 * The bounds, or `null` where every one of them has settled on the observation
 * (see {@link useMarkedApart}), so they are neither marked nor spoken. `at` is
 * the observation on the 0..1 track: the fill's end for the value's band, the
 * track's end for the capacity's.
 */
function useBoundsApart(
  at: number,
  bounds: MeterBounds | null,
): MeterBounds | null {
  const drawn = useMarkedApart(
    bounds === null
      ? undefined
      : standsApart(at, [bounds.lo, bounds.hi], placedOnScale()),
  );
  return drawn ? bounds : null;
}

/**
 * The intervals appended to what the track already announces, since the marks
 * are shapes with no reading of their own. A band is said as plain
 * containment, with no statistics vocabulary; the capacity's interval is its
 * own clause.
 */
function withBands(
  spoken: string,
  bounds: MeterBounds | null,
  endBounds: MeterBounds | null,
  shared?: FormatQuantityOptions,
): string {
  const said = (bound: MeterBounds, lead: string): string => {
    const lo = speakQuantity(bound.loSaid, shared);
    const hi = speakQuantity(bound.hiSaid, shared);
    // The connector tells a listener which two of three numbers are the band.
    return `${lead}with bands at ${lo} and ${hi}`;
  };
  const clauses = [
    bounds === null ? null : said(bounds, ""),
    endBounds === null ? null : said(endBounds, "capacity "),
  ].filter((clause): clause is string => clause !== null);
  return clauses.length === 0 ? spoken : `${spoken}, ${clauses.join(", ")}`;
}

/**
 * A bound's place along the track, as a percentage. Two decimals, since a band
 * half a percent wide is a real claim; clamped, since a model fitted near a
 * limit routinely bounds past it.
 */
function boundPct(fraction: number): number {
  if (!Number.isFinite(fraction)) return 0;
  const clamped = Math.min(1, Math.max(0, fraction));
  return Math.round(clamped * 10_000) / 100;
}

/**
 * A mark's position. It straddles its bound, except at the two ends, where it
 * tucks fully inside the track so it is not clipped.
 */
function markAt(fraction: number): {
  style: { left: string; transform: string };
} {
  const pct = boundPct(fraction);
  const shift = pct <= 0 ? 0 : pct >= 100 ? -2 : -1;
  return { style: { left: `${pct}%`, transform: `translateX(${shift}px)` } };
}

interface MeterBarProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  label: string;
  layout: MeterLayout;
  hideLabel: boolean;
  /** Whether a long label wraps rather than being cut. */
  wrapLabel: boolean;
  /** Whether the figure is kept on a line under a bar drawn alone. */
  statement: boolean;
  /** The fill, as the whole percent `aria-valuenow` and the track both take. */
  pct: number;
  tone: Tone;
  fillColor?: string;
  /** Whether the axis has stopped being current. See `BarTrack`. */
  trackHeld: boolean;
  /**
   * Whether the figure has stopped being current: one treatment for the whole
   * meter rather than a mark per entry.
   */
  fillHeld: boolean;
  /** The value for the eye, as markup. */
  display: ReactNode;
  /** The same value for the ear, as the string an attribute can hold. */
  spoken: string;
  /** Where the model's two bounds sit, or `null` where it offers none. */
  bounds: MeterBounds | null;
  /** Where an uncertain capacity puts the track's end, or `null`. */
  endBounds: MeterBounds | null;
}

/**
 * The meter as it is drawn, given a fill fraction and the two forms of the
 * value that goes with it.
 */
function MeterBar({
  label,
  layout,
  hideLabel,
  wrapLabel,
  statement,
  pct,
  tone,
  fillColor,
  trackHeld,
  fillHeld,
  display,
  spoken,
  bounds,
  endBounds,
  ...rest
}: MeterBarProps) {
  return (
    <MeterFrame
      layout={layout}
      label={label}
      display={display}
      hideHead={hideLabel}
      wrapLabel={wrapLabel}
      statement={statement}
      {...rest}
    >
      <BarTrack
        percent={pct}
        tone={tone}
        fillColor={fillColor}
        trackHeld={trackHeld}
        fillHeld={fillHeld}
        role="meter"
        aria-label={label}
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuetext={spoken}
      />
      {/* Decorative: what the marks say is already in `aria-valuetext`. */}
      {(bounds !== null || endBounds !== null) && (
        <Meter__Marks aria-hidden="true">
          {bounds !== null && (
            <>
              <Meter__Bound data-bound="lo" {...markAt(bounds.lo)} />
              <Meter__Bound data-bound="hi" {...markAt(bounds.hi)} />
            </>
          )}
          {endBounds !== null && (
            <>
              <Meter__Bound data-end-bound="lo" {...markAt(endBounds.lo)} />
              <Meter__Bound data-end-bound="hi" {...markAt(endBounds.hi)} />
            </>
          )}
        </Meter__Marks>
      )}
    </MeterFrame>
  );
}

/**
 * The label, the figure and the bar, placed by `layout`.
 *
 * `children` is what goes in the bar: the track, and the marks over it. In the
 * stacked form the label and figure share a head line above it; in the row form
 * all three are siblings on one line, the bar between the two words.
 */
function MeterFrame({
  rowAction,
  layout,
  label,
  display,
  hideHead = false,
  wrapLabel = false,
  statement = false,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLDivElement>, "children"> & {
  layout: MeterLayout;
  label: string;
  display: ReactNode;
  rowAction?: ReactNode;
  /** Draw the bar alone; the track carries the name and the value. */
  hideHead?: boolean;
  /** Let the label wrap instead of ending in an ellipsis. */
  wrapLabel?: boolean;
  /** With `hideHead`, keep the figure on a line under the bar. */
  statement?: boolean;
  children: ReactNode;
}) {
  if (hideHead) {
    return (
      <Meter__Root $row={false} {...rest}>
        <Meter__Bar $row={false}>{children}</Meter__Bar>
        {statement && (
          <Meter__Statement data-meter-part="statement">
            {display}
          </Meter__Statement>
        )}
      </Meter__Root>
    );
  }
  if (layout === "row") {
    return (
      <Meter__Root $row data-meter-row="" {...rest}>
        <Meter__Label data-meter-part="label">{label}</Meter__Label>
        <Meter__Bar $row data-meter-part="bar">
          {children}
        </Meter__Bar>
        <Meter__Value
          $row
          $hasAction={rowAction != null}
          data-meter-part="figure"
        >
          {display}
          {rowAction && <Meter__RowAction>{rowAction}</Meter__RowAction>}
        </Meter__Value>
      </Meter__Root>
    );
  }
  return (
    <Meter__Root $row={false} {...rest}>
      <Meter__Head>
        <Meter__Label $wrap={wrapLabel}>{label}</Meter__Label>
        <Meter__Value $row={false}>{display}</Meter__Value>
      </Meter__Head>
      <Meter__Bar $row={false}>{children}</Meter__Bar>
    </Meter__Root>
  );
}

/**
 * The two halves, written and spoken at one rung, so a tank never reads
 * `999 m / 1.0 km`. The `<Unit>`s report into the enclosing
 * `<UnitSharedFormat>`; the spoken string cannot report by rendering, so this
 * component reports on its behalf and writes it at the settled rung.
 */
function MeterPairBar<UnitSymbol extends string = string>({
  value,
  capacity,
  shown,
  held,
  at,
  valueLabel,
  valueLabelNode,
  reckoned,
  ...bar
}: Omit<MeterBarProps, "display" | "spoken" | "bounds"> &
  Pick<MeterProps<UnitSymbol>, "valueLabel" | "valueLabelNode"> & {
    reckoned: boolean;
    value: UnitValue<UnitSymbol> | null;
    capacity: UnitValue<UnitSymbol> | null;
    shown: Half<UnitSymbol>;
    held: Half<UnitSymbol>;
    /** Where the fill ends, as the 0..1 the bounds are compared against. */
    at: number;
  }) {
  // A figure overridden in both forms is neither drawn nor spoken, so it sits out of the group.
  const reporting = valueLabel === undefined;
  const fromValue = useSharedFormat(reporting ? shown.figure : undefined);
  const fromCapacity = useSharedFormat(reporting ? held.figure : undefined);
  // One group, so both halves hear the same answer; either serves, and on the first pass neither has one yet.
  const shared = fromValue ?? fromCapacity ?? {};
  /*
   * A row writes the symbol once, after the capacity (`960 / 1,000 units`), and
   * the pair carries one mark at its end, the one its figures would have
   * drawn. Which half aged is still drawn on the bar.
   */
  const pairMark =
    resolveCurrency(value, { drawsReckoning: reckoned }).mark ??
    resolveCurrency(capacity, { drawsReckoning: reckoned }).mark;
  const caption =
    heldCaption(value, reckoned) ?? heldCaption(capacity, reckoned);
  const display =
    valueLabelNode ??
    (valueLabel !== undefined ? (
      <HeldLabel caption={caption}>{valueLabel}</HeldLabel>
    ) : bar.layout === "row" ? (
      <Meter__Pair $kind={pairMark ?? undefined}>
        <Unit value={value} hideUnitInGroup reckoned={reckoned} />
        {" / "}
        <Unit value={capacity} reckoned={reckoned} />
        {pairMark !== null && <ReckoningMark kind={pairMark} />}
      </Meter__Pair>
    ) : (
      <>
        <Meter__Amount value={value} reckoned={reckoned} />
        {" / "}
        <Unit value={capacity} reckoned={reckoned} />
      </>
    ));
  const spoken =
    valueLabel === undefined
      ? `${speakQuantity(shown.figure, shared)} of ${speakQuantity(held.figure, shared)}`
      : sayCaption(valueLabel, caption);
  // The band's ends are written at the group's rung but never reported into it, since they are only spoken.
  const bounds = useBoundsApart(
    at,
    boundsOn(shown.reading, shown.figure, held.figure),
  );
  return (
    <MeterBar
      {...bar}
      display={display}
      spoken={withBands(spoken, bounds, bar.endBounds, shared)}
      bounds={bounds}
    />
  );
}

/**
 * The narrowest a row meter's bar is drawn in a `MeterStack`, in pixels. A
 * number, since the stack does arithmetic with it.
 */
const ROW_BAR_FLOOR_PX = 48;

/**
 * A vertical list of {@link Meter} children. Row meters in it share columns, so every label,
 * bar and figure lines up. Useful for letting the operator compare several
 * resources at a glance. Used by the fuel status widget. Where the figures do
 * not fit beside the bars, every figure moves under its bar.
 *
 * @category Meter
 */
export function MeterStack({
  children,
  ...rest
}: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const stack = ref.current;
    if (!stack || typeof ResizeObserver === "undefined") return;
    const place = () => {
      // A stack that has not been laid out has no width to decide against.
      if (stack.clientWidth === 0) return;
      stack.toggleAttribute("data-figures-below", !figuresFitBeside(stack));
    };
    /*
     * Moving the figures resizes elements this observer is already watching, so the move is made on the next frame: made inside the delivery it ends the frame with undelivered observations, which the browser reports as a loop error.
     */
    let frame = 0;
    const placeNextFrame = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    // Every label and figure is observed too, since a figure growing a digit can push the list over the line.
    const resize = new ResizeObserver(placeNextFrame);
    const watch = () => {
      resize.disconnect();
      resize.observe(stack);
      for (const part of rowParts(stack)) resize.observe(part);
    };
    const rows = new MutationObserver(watch);
    rows.observe(stack, { childList: true, subtree: true });
    watch();
    place();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      rows.disconnect();
    };
  }, []);
  return (
    <Meter__Stack ref={ref} {...rest}>
      {children}
    </Meter__Stack>
  );
}

/**
 * Keeps a row meter on its `MeterStack`'s columns while it shares one cell of
 * the stack with other lines, such as a caption under the bar. Wrap the meter
 * and the extra lines in one group. Used by the stage stack of the fuel status
 * widget.
 *
 * @category Meter
 */
export const MeterRowGroup = styled.div.attrs({
  "data-meter-row-group": "",
} as HTMLAttributes<HTMLDivElement>)`
  grid-column: 1 / -1;
  display: grid;
  grid-template-columns: subgrid;
  row-gap: var(--gap-meter-rows);
  min-width: 0;

  & > * {
    grid-column: 1 / -1;
    min-width: 0;
  }
`;

/** The labels and figures of the row meters the stack lines up. */
function rowParts(stack: HTMLElement): HTMLElement[] {
  return Array.from(
    stack.querySelectorAll<HTMLElement>(
      ':scope > [data-meter-row] > [data-meter-part="label"], ' +
        ':scope > [data-meter-row] > [data-meter-part="figure"], ' +
        ':scope > [data-meter-row-group] > [data-meter-row] > [data-meter-part="label"], ' +
        ':scope > [data-meter-row-group] > [data-meter-row] > [data-meter-part="figure"]',
    ),
  );
}

/**
 * Whether the widest label, a bar at its floor and the widest figure fit on
 * one line of the stack.
 *
 * Measured from the parts' own content widths, which do not change with the
 * decision, so the answer does not flip-flop.
 */
function figuresFitBeside(stack: HTMLElement): boolean {
  const parts = rowParts(stack);
  if (parts.length === 0) return true;
  let label = 0;
  let figure = 0;
  for (const part of parts) {
    if (part.dataset.meterPart === "label") {
      label = Math.max(label, unwrappedWidth(part));
    } else {
      figure = Math.max(figure, unwrappedWidth(part));
    }
  }
  const style = getComputedStyle(stack);
  const px = (v: string) => Number.parseFloat(v) || 0;
  const gap = px(style.columnGap);
  const room =
    stack.clientWidth - px(style.paddingLeft) - px(style.paddingRight);
  return label + gap + ROW_BAR_FLOOR_PX + gap + figure <= room;
}

/**
 * A part's width on one line, read with wrapping briefly turned off, since a
 * wrapped part takes the column's width rather than its own.
 */
function unwrappedWidth(part: HTMLElement): number {
  const before = part.style.whiteSpace;
  part.style.whiteSpace = "nowrap";
  const width = part.scrollWidth;
  part.style.whiteSpace = before;
  return width;
}

/*
 * Three columns: label, bar, figure, or two with the figures below. A label
 * wraps rather than truncating, since a truncated name reads as a different meter.
 */
const Meter__Stack = styled.div`
  display: grid;
  grid-template-columns:
    minmax(min-content, max-content)
    minmax(${ROW_BAR_FLOOR_PX}px, 1fr)
    max-content;
  gap: var(--gap-meter-columns);
  width: 100%;

  & > * {
    grid-column: 1 / -1;
    min-width: 0;
  }

  & > [data-meter-row],
  & > [data-meter-row-group] > [data-meter-row] {
    display: grid;
    grid-template-columns: subgrid;
    column-gap: normal;
  }

  & > [data-meter-row] > [data-meter-part="label"],
  & > [data-meter-row-group] > [data-meter-row] > [data-meter-part="label"] {
    white-space: normal;
  }

  &[data-figures-below] {
    grid-template-columns:
      minmax(min-content, max-content)
      minmax(${ROW_BAR_FLOOR_PX}px, 1fr);
  }

  &[data-figures-below] > [data-meter-row] > [data-meter-part="bar"],
  &[data-figures-below]
    > [data-meter-row-group]
    > [data-meter-row]
    > [data-meter-part="bar"] {
    grid-column: 2 / -1;
  }

  &[data-figures-below] > [data-meter-row] > [data-meter-part="figure"],
  &[data-figures-below]
    > [data-meter-row-group]
    > [data-meter-row]
    > [data-meter-part="figure"] {
    grid-column: 1 / -1;
  }
`;

/** A mark sits one pixel inside each edge of the track, in a layer over it. */
const MARK_INSET = "1px";

/* In the row form the three parts wrap rather than shrink. */
const Meter__Root = styled.div<{ $row: boolean }>`
  display: flex;
  width: 100%;
  min-width: 0;
  ${({ $row }) =>
    $row
      ? css`
          flex-direction: row;
          flex-wrap: wrap;
          align-items: center;
          column-gap: var(--gap-meter-columns);
          row-gap: var(--gap-caption);
        `
      : css`
          flex-direction: column;
          gap: var(--gap-caption);
        `}
`;

const Meter__Head = styled.div`
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: var(--gap-label-value);
  min-width: 0;
  /* The value may drop to its own line at narrow widths rather than crushing the label. */
  flex-wrap: wrap;
`;

const Meter__Label = styled.span<{ $wrap?: boolean }>`
  font-size: var(--font-size-caption);
  color: var(--color-text-muted);
  text-transform: uppercase;
  letter-spacing: calc(0.06em * var(--tracking-scale));
  ${({ $wrap }) =>
    $wrap
      ? "overflow-wrap: anywhere;"
      : "white-space: nowrap; overflow: hidden; text-overflow: ellipsis;"}
  /* Never shrinks below the name: overflow hidden zeroes a flex item's automatic minimum size. */
  flex: 0 0 auto;
  max-width: 100%;
`;

/* A control on the figure's line. The row takes the target's full height, so the targets of stacked rows never overlap. */
const Meter__RowAction = styled.span`
  display: inline-flex;
  align-items: center;
  vertical-align: middle;
`;

/*
 * The closing mark of a figure is drawn just past the figure's end, in room
 * its container holds whether or not there is a mark, so the figure's own box
 * is the same either way. The closing figure is the last element, or the one
 * before a row's control. A mark earlier in a caller's own node keeps the room
 * its figure reserves.
 */
const closingMarkPastTheEnd = css`
  & > span:last-child::after,
  & > span:has(+ ${() => Meter__RowAction})::after {
    content: none;
  }
  & > span:last-child > [data-held-mark],
  & > span:has(+ ${() => Meter__RowAction}) > [data-held-mark] {
    right: auto;
    left: calc(100% + ${MARK_GAP});
  }
`;

/*
 * A row's figure holds the inset alone, since a wider figure moves every
 * figure of a list under its bar sooner. The closing mark
 * is drawn against the inset's outer edge, which leaves the usual space before
 * a filled mark and sets the wider hollow one against the figure.
 */
const rowMarkInTheInset = css`
  padding-right: var(--inset-meter-mark);
  & > span:last-child > [data-held-mark] {
    left: auto;
    right: calc(-1 * var(--inset-meter-mark));
  }
`;

/* A pair wider than the row breaks between its two figures, so neither is cut. */
const rowFigureWraps = css`
  white-space: normal;
  text-align: right;
`;

/* Beside a row's control the figure wraps in its own column, and the control stays on its right. A mark sits before the control, so no room is held past it. */
const rowFigureBesideAction = css`
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding-right: 0;
`;

/* The row form writes its figure a step smaller, so a dense list keeps one line per meter. */
const Meter__Value = styled.span<{ $row: boolean; $hasAction?: boolean }>`
  font-size: ${({ $row }) =>
    $row ? "var(--font-size-compact)" : "var(--font-size-value)"};
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  flex: 0 0 auto;
  /* Pins the value to the trailing edge on the shared line and when it wraps to its own. */
  margin-left: auto;
  max-width: 100%;
  overflow: ${({ $hasAction }) => ($hasAction ? "visible" : "hidden")};
  text-overflow: ellipsis;
  ${closingMarkPastTheEnd}
  /* Room for the mark at the end of the figure, held whether or not there is one, so a figure that stops updating moves nothing. */
  padding-right: max(calc(${WIDEST_MARK} + ${MARK_GAP}), var(--inset-meter-mark));
  ${({ $row }) => ($row ? rowMarkInTheInset : "")}
  ${({ $row }) => ($row ? rowFigureWraps : "")}
  ${({ $row, $hasAction }) => ($row && $hasAction ? rowFigureBesideAction : "")}
`;

/* The figure under a bar drawn alone: the row form's smaller step, since it annotates the bar rather than heading it. */
const Meter__Statement = styled.span`
  font-size: var(--font-size-compact);
  color: var(--color-text-primary);
  font-variant-numeric: tabular-nums;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  ${closingMarkPastTheEnd}
`;

/* The layer the marks are drawn in, over the track rather than inside its clip. */
const Meter__Marks = styled.div`
  position: absolute;
  inset: 0;
  pointer-events: none;
`;

/* The track and the marks over it, in one box the marks are positioned against. */
const Meter__Bar = styled.div<{ $row: boolean }>`
  position: relative;
  ${({ $row }) =>
    $row
      ? css`
          flex: 1 1 28px;
          min-width: 28px;
        `
      : ""}
`;

/*
 * The amount of a stacked pair. It holds the room for its own mark before the
 * slash whether or not it has one, and the mark is drawn in that room.
 */
const Meter__Amount = styled(Unit)`
  padding-right: calc(${WIDEST_FILLED_MARK} + ${MARK_GAP});
  &&::after {
    content: none;
  }
` as typeof Unit;

/* One nowrap box for the row form's pair, so its single mark sits after the whole phrase and the figures inside it carry none. */
const Meter__Pair = styled(HeldHost)`
  /* One box the row's figure can wrap inside, so the mark still sits at its end. */
  display: inline-block;
  white-space: inherit;
  & > span > [data-held-mark] {
    display: none;
  }
  & > span::after {
    content: none;
  }
`;

/**
 * One end of the model's interval: a 2px tick across the track. Neutral and
 * two-toned (dimmed white with a dark hairline) so it reads over the empty
 * track and over any fill colour.
 */
const Meter__Bound = styled.div`
  position: absolute;
  top: ${MARK_INSET};
  bottom: ${MARK_INSET};
  width: 2px;
  background: var(--color-text-primary);
  /* Inset and outset, so the mark keeps an edge against a light or saturated fill on either side of its end. */
  box-shadow:
    0 0 0 1px color-mix(in srgb, var(--color-shadow) 55%, transparent),
    inset 0 0 0 0.5px color-mix(in srgb, var(--color-shadow) 35%, transparent);
  opacity: 0.62;
  pointer-events: none;
`;
