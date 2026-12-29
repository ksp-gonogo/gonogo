import {
  type BandKind,
  bandIn,
  type Reading,
  type UncertaintyBand,
  type Value,
} from "@ksp-gonogo/sitrep-sdk";
import type { ReactNode } from "react";
import styled, { css } from "styled-components";
import { ReckoningMark, reservesMark } from "./HeldMark";
import { MicroscopeIcon, StarIcon } from "./Icons";
import type { ReckoningMarking } from "./readingCurrency";
import {
  figureAttributes,
  resolveCurrency,
  type UnitValue,
} from "./readingCurrency";
import type { MarkKind } from "./reckoningMarkSpec";
import { SpokenAs, writtenSign } from "./SpokenAs";
import { standsApart, writtenAs } from "./standsApart";
import { Tooltip, useTooltip } from "./Tooltip";
import { useInSharedFormat, useSharedFormat } from "./UnitSharedFormat";
import {
  ATTACHED_SYMBOLS,
  displaySymbol,
  type FormatQuantityOptions,
  type FormatsFor,
  formatQuantity,
  kindOfUnit,
  type PresentableAs,
  readsAsOneFigure,
  speakFullDuration,
  speakQuantity,
  splitCurrencyCompound,
  wordForSymbol,
} from "./units";
import { useMarkedApart } from "./useMarkedApart";
import { VisuallyHidden } from "./VisuallyHidden";

const ATTACHED = ATTACHED_SYMBOLS;

/** Kinds shown as a glyph rather than text, keyed on the displayed symbol. Funds keeps its `f`, the game's own convention. */
const ICON_BY_SYMBOL = {
  sci: MicroscopeIcon,
  rep: StarIcon,
} as const;

const Unit__Span = styled.span<{ $attached: boolean; $icon: boolean }>`
  /* Relative to the parent's font size with a floor; attached symbols keep full size, and icons take 0.9em so a thin stroke stays legible. */
  font-size: ${({ $attached, $icon }) =>
    $attached ? "1em" : $icon ? "0.9em" : "max(0.72em, 10px)"};
  /* No margin: the number-unit gap is a thin space character in the markup, so it survives copying. */
  /* "m/s" and "kg/m³" must never wrap mid-symbol. */
  white-space: nowrap;
  /* A unit must survive an uppercasing parent: m and M are metre and mega. */
  text-transform: none;
  /* A glyph centres on the digits beside it rather than sitting on their baseline; the offset is in em so it holds at every size. */
  ${({ $icon }) =>
    $icon
      ? "display: inline-flex; align-items: center; vertical-align: -0.12em;"
      : ""}
`;

// A held figure is relatively positioned and reserves the mark's room at its end, so the mark sits inside the box that a clipping edge cuts and a line never lands the mark alone.
const Unit__Quantity = styled.span<{
  $mark: MarkKind | null;
  $elsewhere?: boolean;
}>`
  white-space: nowrap;
  ${({ $mark, $elsewhere }) =>
    $mark !== null
      ? css`
          position: relative;
          ${reservesMark($mark, $elsewhere)}
        `
      : ""}
`;

// Dimmer than the value but never smaller: a qualifier must recede without becoming unreadable.
const Unit__Interval = styled.span`
  color: var(--color-text-muted);
  white-space: nowrap;
`;

// The spoken staleness caption, excluded from selection so copying a readout does not pick it up.
const Unit__Currency = styled(VisuallyHidden)`
  user-select: none;
`;

// The spoken unit word, excluded from selection so copying "12.4 km" does not also yield "kilometres".
const Unit__Word = styled(VisuallyHidden)`
  user-select: none;
`;

export type { UnitValue } from "./readingCurrency";

/** U+2009 thin space. SI puts a space between a number and its unit. */
const THIN_SPACE = "\u2009";

/**
 * The model's interval, written against the figure on screen at the value's own rung, so it never prints as `1 km ± 25 m`.
 *
 * `±` is used only where the two half-widths agree to the precision shown and the band's value is the figure being drawn, since `±` reads as an offset from the number beside it. Otherwise the range form prints the model's own two ends.
 */
function toInterval<UnitSymbol extends string>(
  shown: Value<UnitSymbol>,
  band: UncertaintyBand<UnitSymbol> | undefined,
  opts: FormatQuantityOptions,
  rung: string,
): Interval | null {
  if (band === undefined) return null;
  const write = <OtherUnit extends string>(
    quantity: Value<OtherUnit>,
  ): string =>
    formatQuantity(quantity.magnitude, quantity.unit, {
      ...opts,
      format: rung,
    }).value;
  const width = (from: Value<UnitSymbol>, to: Value<UnitSymbol>): string =>
    write(to.minus(from));
  // Ends that print as the same text draw as one approximate figure, by the same test `<Band>` uses; an interval that stands nowhere apart from the figure on screen adds nothing.
  const oneFigure = readsAsOneFigure([band.lo, band.hi], {
    ...opts,
    format: rung,
  });
  const below = width(band.lo, band.value);
  const above = width(band.value, band.hi);
  // Half-widths that both write as zero, from ends that straddle a rounding boundary, claim nothing to read.
  const writesZero = (text: string): boolean =>
    /^[-+\u2212]?[0.,\s]*$/.test(text);
  const noWidth = writesZero(below) && writesZero(above);
  const anchored = write(band.value) === write(shown);
  // The spoken ends carry the unit's word; the written ends carry no symbol because one `<UnitSymbol>` follows the pair.
  const spoken = { ...opts, format: rung };
  return {
    apart:
      (oneFigure || !noWidth) &&
      standsApart(shown, [band.lo, band.hi], writtenAs(write)),
    oneFigure,
    plusMinus:
      !oneFigure && !noWidth && anchored && below === above ? above : null,
    lo: write(band.lo),
    hi: write(band.hi),
    loSaid: speakQuantity(band.lo, spoken),
    hiSaid: speakQuantity(band.hi, spoken),
    kind: band.kind,
  };
}

/** The interval as it is written and as it is qualified. See {@link toInterval}. */
interface Interval {
  /** Whether it says something the figure on screen does not. */
  apart: boolean;
  /** Whether both ends print as the same text, so only `lo` is drawn. */
  oneFigure: boolean;
  /** The half-width, where the short form is honest, and null where it is not. */
  plusMinus: string | null;
  /** The low end for the eye: no symbol, since the pair shares one. */
  lo: string;
  hi: string;
  /** The low end for the ear, with the unit's word rather than its symbol. */
  loSaid: string;
  hiSaid: string;
  kind: BandKind;
}

/** The hover text: the staleness sentence, the band's claim (plain containment, as a meter's is), or both. */
function hover(
  caption: string | null,
  interval: Interval | null,
): string | null {
  const said =
    interval === null
      ? null
      : `with bands at ${interval.loSaid} and ${interval.hiSaid}`;
  if (caption === null) return said;
  return said === null ? caption : `${caption}, ${said}`;
}

/**
 * Props for {@link Unit}. The formatter options it extends (`decimals`, `scale`
 * and the rest) apply to the number drawn. Useful for showing the operator a
 * quantity with its unit. Taken by {@link Unit}.
 *
 * @category Unit
 */
export interface UnitProps<UnitSymbol extends string = string>
  extends Omit<FormatQuantityOptions, "format" | "as"> {
  /**
   * The quantity to show; it carries its own unit. Absent or null renders the null token, so a read can be handed straight over without a gate; zero renders as zero.
   *
   * A whole {@link Reading} also draws whether the number is current.
   */
  value?: UnitValue<UnitSymbol> | null;
  /**
   * Pin the unit rather than letting the value's size choose it, where
   * convention calls for one: km/h on a launch broadcast, km/s in a technical
   * readout. Takes a registered unit of the value's kind.
   *
   * Validated against the value's kind: it checks on a speed and is a type error on a length.
   */
  format?: FormatsFor<UnitSymbol>;
  /**
   * Show the value in a different unit of the same kind: `as="°C"` on a kelvin
   * field, `as="g"` on an m/s² one. The contract says what the field is, this
   * says what the operator wants to read. Takes everything `format` takes and
   * also the presentation-only units of the kind, such as `°C`.
   *
   * Validated against the value's kind, as `format` is. A cross-kind request at runtime renders the value in its own unit.
   */
  as?: PresentableAs<UnitSymbol>;
  /**
   * Draw the number without its symbol, for a member of a group that prints the
   * symbol once at the end: `1234/2000 rpm` rather than `1234 rpm/2000 rpm`.
   *
   * Honoured only inside a `<UnitSharedFormat>`; on a lone `<Unit>` it does nothing, since a number with no unit near it is not a readout. The value still counts toward the unit the group settles on. The symbol is hidden from the accessibility tree as well as the screen.
   */
  hideUnitInGroup?: boolean;
  /**
   * Draw the reading's model in place of its observation, where the model has
   * one. The figure is always marked as modelled wherever it is not a reading
   * of now (a blue triangle, where a held figure takes the warning dot), so it
   * never passes for an observed one. For a figure a
   * person reads as the truth about now (a position, an altitude, a clock);
   * leave it off where the number is an input to a computation.
   */
  reckoned?: boolean;
  /**
   * The mark and words for a figure derived from a reading rather than read
   * off one (see {@link derivedMarking}), where `value` is a bare quantity that
   * carries none of its own. Ignored when `value` is a whole `Reading`.
   */
  marked?: ReckoningMarking | null;
  /**
   * Says the figure is of something other than what its label names (a
   * strength measured on another route), in the words given. The figure's mark
   * is then drawn hollow, a ring where the figure is a reading of now, and the
   * words follow whatever the figure already says about how current it is.
   */
  elsewhere?: string | null;
  /** A bare unit token, rendered as a symbol with no number. Used only when `value` is not passed; prefer passing a value. */
  children?: ReactNode;
  /** A class for the outer element, so a styled-component can extend it. */
  className?: string;
}

/** The symbol half: the glyph or icon, plus the word that replaces it in the accessibility tree. */
function UnitSymbol({
  token,
  className,
  spaced,
}: {
  token: string;
  className?: string;
  spaced: boolean;
}) {
  const symbol = displaySymbol(token, kindOfUnit(token));

  // Category kinds (count, id, text, flag, enum, n/a) display as an empty string: they name what a field is, not a unit.
  if (symbol === "") return null;

  const word = wordForSymbol(symbol);
  // A currency over something ("sci/day") keeps its glyph and writes the rest as text after it.
  const compound = splitCurrencyCompound(symbol);
  const Glyph =
    ICON_BY_SYMBOL[(compound?.head ?? symbol) as keyof typeof ICON_BY_SYMBOL];
  const attached = ATTACHED.has(symbol);

  // The word replaces the symbol in the accessibility tree; a symbol with no word stays announced rather than the unit vanishing.
  const spoken = word !== undefined;

  return (
    <>
      {spaced && !attached ? THIN_SPACE : null}
      <Tooltip text={word} announce={false}>
        <Unit__Span
          $attached={attached}
          $icon={Glyph !== undefined}
          className={className}
          data-unit={token}
        >
          {Glyph ? (
            <>
              <Glyph size="1em" />
              {compound && <span aria-hidden="true">/{compound.rest}</span>}
            </>
          ) : spoken ? (
            <span aria-hidden="true">{symbol}</span>
          ) : (
            symbol
          )}
          {spoken && <Unit__Word data-unit-word=""> {word}</Unit__Word>}
        </Unit__Span>
      </Tooltip>
    </>
  );
}

/**
 * A quantity, rendered whole: `<Unit value={altitude} />`. The value carries
 * its own unit, so the call site names neither the unit nor the format. Useful
 * for showing the operator a figure with its unit, formatted the same way in
 * every widget. Used by the maneuver planner's burn rows and the settings.
 *
 * An absent or null value renders `NULL_DISPLAY`, never blank space, and a magnitude of zero keeps its zero.
 *
 * Handed a `Reading<Value<UnitSymbol>>`, it also draws whether the number is current, in three treatments:
 * - current (`observed`): drawn as a bare `Value` is, with no mark
 * - no number (`pending`, `unowned`, `absent`): the null token
 * - held (`held`, any grade): the last observation in full, marked by a square at superscript height in the warning hue, with the grade and the `asOfUt` instant on hover and in the spoken caption
 *
 * With `reckoned`, a reading with a model draws the model's figure and marks it modelled (a blue triangle) wherever it is not a reading of now.
 *
 * The mark is out of flow, so a column never reflows when a channel goes quiet, and it is not a live region: a widget that wants the change announced wraps its readout in `role="status"`. Without `reckoned` it never draws a reckoned figure, so a modelled value never passes for an observed one; do not pull a figure out of a reading's reckoning and hand it to a plain `Unit`.
 *
 * A held reading whose model publishes an {@link UncertaintyBand} also shows the interval (`1 km ± 0.025 km`, `1 km (0.97 to 1.03 km)`, `1 km (~1.2 km)`). A current reading shows none, and a band in another unit draws nothing.
 *
 * The symbol is sized relative to the text around it (never below 10px) and takes its colour, so it needs no size or tone prop and keeps the value's tone at the value's contrast. A symbol that attaches to the number (`22°`, but `22 °C`) is set with no space and keeps full size: the plane-angle marks and the currency marks. Every symbol is replaced in the accessibility tree by its spoken word.
 *
 * `<Unit>` is the way to put a quantity on screen as a React node. Where only text is accepted (an SVG `<text>`, a tooltip, a canvas), write it with {@link writeQuantity} instead. Hand it the value as it arrived (never pre-scaled) and let it choose the unit; pin one with `format` or convert with `as` only where convention calls for it.
 *
 * @example
 * ```tsx
 * import { useTelemetry, value } from "@ksp-gonogo/sitrep-sdk";
 * import { Stack, Unit } from "@ksp-gonogo/ui-kit";
 *
 * function Readouts(props: { bodyRadiusMetres: number }) {
 *   const flight = useTelemetry("vessel.flight");
 *   // The first three are fields of a Topic, each a whole Reading, so each
 *   // draws the held mark when the Topic goes quiet. The last is a bare
 *   // number, wrapped with its SI unit.
 *   return (
 *     <Stack>
 *       <Unit value={flight.altitudeAsl} />
 *       <Unit value={flight.verticalSpeed} decimals={1} />
 *       <Unit value={flight.surfaceSpeed} format="km/h" />
 *       <Unit value={value("m", props.bodyRadiusMetres)} />
 *     </Stack>
 *   );
 * }
 * ```
 *
 * @category Unit
 * @categoryDescription Unit
 * A {@link Unit} puts a value with its unit on screen, formatted the same way
 * everywhere, and every number with a unit is drawn through one. Around it sit the marks for a figure that is held or modelled
 * instead of current, the bands for a figure known only within limits, the
 * null token for no value, and the helpers that write a quantity as text where
 * a node will not do.
 */
export function Unit<UnitSymbol extends string = string>({
  value,
  children,
  className,
  // Kept out of `opts`, which goes to the formatter: this is about drawing, not the number.
  hideUnitInGroup,
  reckoned,
  marked,
  elsewhere,
  ...opts
}: UnitProps<UnitSymbol>) {
  const resolvedCurrency = resolveCurrency(value, { drawsReckoning: reckoned });
  // A bare quantity is current by construction, so a derived figure's mark comes from the caller.
  const currency =
    marked != null && !resolvedCurrency.held && resolvedCurrency.shown != null
      ? {
          ...resolvedCurrency,
          held: true,
          mark: marked.kind,
          caption: marked.caption,
        }
      : resolvedCurrency;
  const { shown, held, mark: ownMark, band } = currency;
  const hollow = elsewhere != null && elsewhere !== "" && shown != null;
  // A reading of now carries no mark of its own, and takes the ring where it is of something else.
  const mark: MarkKind | null = ownMark ?? (hollow ? "current" : null);
  const caption = hollow
    ? [currency.caption, elsewhere].filter(Boolean).join("; ")
    : currency.caption;
  /*
   * Reports to an enclosing `<UnitSharedFormat>` and returns the format the group settled on; inert with no scope above it.
   * A held member reports as a live one does, so a column's rung does not move when one cell stops updating.
   */
  const shared = useSharedFormat(shown, opts);

  // Membership, not `shared !== undefined`: a group over a unit with no ladder (`rpm`) settles nothing yet still hides the symbol.
  const inGroup = useInSharedFormat();
  const hideSymbol = hideUnitInGroup === true && inGroup;

  /*
   * The group's answer goes under this call site's own props, so a caller's pin wins.
   * Render `formatted.symbol`, never `formatted.rung`: a duration interleaves its parts into the value ("2h 14m") with an empty symbol while its rung is still "s".
   */
  const resolved = shared === undefined ? opts : { ...shared, ...opts };
  const formatted = formatQuantity(shown?.magnitude, shown?.unit, resolved);
  // Narrowed to the shown value's unit, never assumed: a band arrives keyed by a runtime path, and `bandIn` answers nothing rather than converting.
  const offered =
    shown == null || band === null || !held
      ? null
      : toInterval(shown, bandIn(band, shown.unit), resolved, formatted.rung);
  const interval = useMarkedApart(offered?.apart) ? offered : null;
  // The hover says in words what the mark says in shape, plus the instant and the band's claim.
  /* A duration is written as its largest unit and the one below it, so the tip and what a screen reader reads carry it whole. */
  const whole = shown == null ? undefined : speakFullDuration(shown);
  const said = hover(caption, interval);
  const { anchor, tip } = useTooltip(
    whole === undefined ? said : said === null ? whole : `${whole}, ${said}`,
  );

  if (value !== undefined || children === undefined) {
    const figure = (
      <>
        {formatted.value}
        {!hideSymbol && <UnitSymbol token={formatted.symbol} spaced />}
      </>
    );
    return (
      <Unit__Quantity
        className={className}
        $mark={mark}
        $elsewhere={hollow}
        {...figureAttributes(currency)}
        {...anchor}
      >
        {whole === undefined ? (
          figure
        ) : (
          <SpokenAs words={`${writtenSign(formatted.value)}${whole}`}>
            {figure}
          </SpokenAs>
        )}
        {interval !== null && (
          <Unit__Interval data-unit-band="">
            {interval.oneFigure ? (
              <>
                {" ("}
                {/* The approximate mark is silent; the word beside it is spoken. */}
                <span aria-hidden="true">~</span>
                <Unit__Word data-unit-word="">approximately </Unit__Word>
                {interval.lo}
              </>
            ) : interval.plusMinus === null ? (
              ` (${interval.lo} to ${interval.hi}`
            ) : (
              ` ± ${interval.plusMinus}`
            )}
            {/* A band is in the figure's unit, so its symbol hides with the main one. */}
            {!hideSymbol && <UnitSymbol token={formatted.symbol} spaced />}
            {interval.plusMinus === null ? ")" : null}
          </Unit__Interval>
        )}
        {/* Silent: the caption below is what gets spoken, and the shape alone carries the meaning (WCAG 1.4.1). */}
        {mark !== null && <ReckoningMark kind={mark} elsewhere={hollow} />}
        {caption !== null && (
          <Unit__Currency data-unit-currency="">, {caption}</Unit__Currency>
        )}
        {tip}
      </Unit__Quantity>
    );
  }

  // A non-string child cannot be looked up, so it renders as given.
  if (typeof children !== "string") {
    return (
      <Unit__Span $attached={false} $icon={false} className={className}>
        {children}
      </Unit__Span>
    );
  }

  return <UnitSymbol token={children} className={className} spaced={false} />;
}
