import type { Tone } from "@ksp-gonogo/sitrep-sdk";
import type { ComponentPropsWithoutRef } from "react";
import styled, { css } from "styled-components";
import { NARROW_PANEL_QUERY } from "./narrowPanel";
import { TONE_TEXT } from "./tone";

/**
 * Where a readout sits: `hero` fills the remaining panel space and centres,
 * `inline` sits baseline-aligned beside other content. Useful for choosing
 * whether a figure is the one the operator reads first. Taken by
 * {@link Readout}.
 *
 * @category Readout
 */
export type ReadoutSize = "hero" | "inline";

const Readout__Box = styled.div<{ $size: ReadoutSize; $tone: Tone }>`
  display: ${({ $size }) => ($size === "hero" ? "flex" : "inline-flex")};
  font-weight: var(--font-weight-bold);
  letter-spacing: calc(0.04em * var(--tracking-scale));
  color: ${({ $tone }) => TONE_TEXT[$tone]};
  ${({ $size }) =>
    $size === "hero"
      ? css`
          flex: 1;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: var(--gap-tiny-content);
          text-align: center;
          /* A fluid size off the type scale, with a line height tuned to it so descenders do not clip. */
          font-size: clamp(20px, 6vw, 38px);
          line-height: 1.05;
          min-width: 0;
        `
      : css`
          align-items: baseline;
          gap: var(--gap-value-tag);
          /* Display tier: the type scale stops at lg, so this stays literal. */
          font-size: 22px;

          /* Too narrow for a caption beside the figure, so it goes under it. */
          ${NARROW_PANEL_QUERY} {
            flex-wrap: wrap;
          }
        `}
`;

/**
 * Props for {@link Readout}. Any other `div` attribute passes through. Useful
 * for giving the operator the one value of a widget that matters most. Taken by
 * {@link Readout}.
 *
 * @category Readout
 */
export interface ReadoutProps extends ComponentPropsWithoutRef<"div"> {
  /** Where it sits: `hero` fills the remaining panel space, `inline` sits beside other content. Defaults to `inline`. */
  size?: ReadoutSize;
  /**
   * Colours the figure with a {@link Tone}: `go`, `caution`, `warn` or `nogo`
   * for a state from best to worst, `offline` for data that is gone, `info` for
   * a note and `neutral` for a figure with no verdict. Defaults to `neutral`.
   * Set it from the state the figure reports, never for decoration.
   */
  tone?: Tone;
}

/**
 * The display-size figure: bold, tracked, coloured by tone. Useful for giving
 * the operator the one value of a widget that matters most. Used by the launch
 * director and the graph readout.
 *
 * `size="hero"` is the dominant value of a widget's tiny form (see
 * {@link TinyEssentials}; ΔV, time to impact and warp rate are examples): it
 * fills the remaining panel space and centres. The default `size="inline"` is the same treatment smaller, sitting beside other
 * content.
 *
 * Pair with {@link ReadoutCaption} for an optional sub-label.
 *
 * @category Readout
 * @categoryDescription Readout
 * Figures that stand on their own: the bold display readout, a labelled stat, a
 * data line, and the stats contributed to a widget.
 */
export function Readout({
  size = "inline",
  tone = "neutral",
  ...rest
}: ReadoutProps) {
  return <Readout__Box $size={size} $tone={tone} {...rest} />;
}

/**
 * A muted uppercase secondary line for a {@link Readout} (a mode tag, say),
 * placed inside it after the figure. Useful for telling the operator what the
 * figure above it measures. Used by the settings version line and the warp
 * control.
 *
 * @category Readout
 */
export const ReadoutCaption = styled.span`
  font-size: var(--font-size-caption);
  font-weight: 400;
  letter-spacing: calc(0.05em * var(--tracking-scale));
  color: var(--color-text-muted);
  text-transform: uppercase;

  /* A caption moves under a wide figure rather than shortening beside it. */
  ${NARROW_PANEL_QUERY} {
    && {
      min-width: min-content;
    }
  }
`;
