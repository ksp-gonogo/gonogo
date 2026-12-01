import type { Tone } from "@ksp-gonogo/sitrep-sdk";
import styled from "styled-components";
import { TONE_LABEL, TONE_MARK, TONE_ON_STATUS, TONE_STATUS } from "../tone";
import type { Severity } from "./severity";

export interface PanelStatusDotProps {
  /** The tone the dot shows: a severity, or `neutral` for badges that report none. */
  severity: Severity | Extract<Tone, "neutral">;
  /** The dot's accessible name in place of its tone's, for a dot standing for badges by their labels. */
  label?: string;
  /** Takes the dot out of the layout. */
  hidden?: boolean;
  /**
   * How many contributors sit at this severity. The number is shown inside the
   * dot only when greater than 1; a single contributor is just the coloured dot.
   * Defaults to 1.
   */
  count?: number;
}

/**
 * One per-severity status dot for a {@link Panel}'s collapsed header. Useful
 * for telling the operator the worst states a panel reports when its title and
 * aside no longer fit side by side. Used by {@link Panel}.
 *
 * The dot is a small coloured disc carrying the count when more than one
 * contributor sits at that severity, growing sideways into a pill when the
 * count takes more than one digit.
 *
 * It carries `role="img"` and an accessible name ("warning", "3 caution")
 * rather than being hidden: in a collapsed header the dot row is the status
 * display, so a screen reader must reach it.
 */
export function PanelStatusDot({
  severity,
  count = 1,
  label,
  hidden,
}: PanelStatusDotProps) {
  const withCount = count > 1;
  return (
    <PanelStatusDot__Root
      data-panel-status-dot=""
      data-severity={severity}
      hidden={hidden}
      role="img"
      aria-label={
        label ??
        (withCount ? `${count} ${TONE_LABEL[severity]}` : TONE_LABEL[severity])
      }
      $mark={TONE_MARK[severity]}
      $digits={withCount ? String(count).length : 1}
    >
      {withCount && (
        <PanelStatusDot__Count
          $fill={TONE_STATUS[severity]}
          $ink={TONE_ON_STATUS[severity]}
        >
          <PanelStatusDot__Digits aria-hidden="true">
            <text x="50%" y="50%" dy="0.365em" textAnchor="middle">
              {count}
            </text>
          </PanelStatusDot__Digits>
        </PanelStatusDot__Count>
      )}
    </PanelStatusDot__Root>
  );
}

// Sized to the panel title's cap-height, not its font-size, so the dot sits inside the title's text line.
const DOT_DIAMETER = "8px";

const PanelStatusDot__Root = styled.span<{
  $mark: string;
  $digits: number;
}>`
  position: relative;
  flex: 0 0 auto;
  display: inline-flex;
  &[hidden] {
    display: none;
  }
  align-items: center;
  justify-content: center;
  /* One fixed diameter whether or not a count is shown; the count is out of flow, so it cannot affect this box's size. */
  height: ${DOT_DIAMETER};
  /* The count's own size, so the width below can be counted in its digits. Digits this size are six pixels tall, which centre in the eight-pixel dot on whole pixels; at seven they are five, and one engine places the baseline half a pixel above or below the middle. */
  font-size: 8px;
  /* More than one digit grows the dot sideways into a pill, keeping its height and its place on the title's line. */
  width: ${({ $digits }) =>
    $digits > 1 ? `calc(${$digits}ch + 4px)` : DOT_DIAMETER};
  border-radius: ${({ $digits }) =>
    $digits > 1 ? "var(--radius-pill)" : "var(--radius-circle)"};
  background: ${({ $mark }) => $mark};
  /* A rim in a lighter tint of the dot's own fill plus a glow bloom, so the dot reads as a lit indicator. */
  box-shadow:
    0 0 0 1px color-mix(in srgb, ${({ $mark }) => $mark} 78%, white),
    0 0 4px 1px ${({ $mark }) => $mark};
`;

/* A lone dot is a mark; one carrying its count is a status fill under its own text, so the count paints that fill over the whole dot. */
const PanelStatusDot__Count = styled.span<{ $fill: string; $ink: string }>`
  /* Out of flow, centred over the fixed parent box with no say over its size. */
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: ${({ $fill }) => $fill};
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
  color: ${({ $ink }) => $ink};
  /* Below the --font-size-2xs floor, which would not fit the 8px dot. */
  font-size: inherit;
  font-variant-numeric: tabular-nums;
  font-weight: var(--font-weight-bold);
  line-height: var(--line-height-flush);
`;

/*
 * The count is SVG text, not a text node: HTML text places its glyph origin on a device pixel
 * independently of where the dot's box snaps, so a dot at a fractional position in a header drew
 * its digits up to a pixel off centre. SVG text is placed from the same box. The half-cap-height
 * shift (0.365em, the digits' cap height of 0.73em halved) puts the digits' middle on the dot's.
 */
const PanelStatusDot__Digits = styled.svg`
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  overflow: visible;
  fill: currentColor;
`;
