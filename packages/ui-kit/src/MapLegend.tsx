import type { ReactNode } from "react";
import styled from "styled-components";

const MapLegend__Row = styled.div`
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--gap-related-comfortable) var(--gap-section);
  font-size: var(--font-size-2xs);
  color: var(--color-text-primary);
`;

const MapLegend__Key = styled.span`
  display: inline-flex;
  align-items: center;
  gap: var(--gap-related-comfortable);
`;

const MapLegend__Swatch = styled.span<{
  $shape: "line" | "box" | "ramp";
  $background: string;
}>`
  display: inline-block;
  flex: none;
  ${({ $shape, $background }) =>
    $shape === "line"
      ? `width: 24px; height: 0; border-top: 2px solid ${$background}; opacity: 0.6;`
      : $shape === "ramp"
        ? `width: 72px; height: 8px; border-radius: var(--radius-regular); background: ${$background};`
        : `width: 14px; height: 9px; background: ${$background};`}
`;

/**
 * The share of its own strength a layer of predicted coverage is drawn at under
 * a map's predicted path and landing zone, so the path and the zone stay
 * readable over it. Useful for drawing the legend swatch of such a layer at
 * the strength the map draws it. Used by the Ground Track, which draws the
 * `ground-track.predicted` layer at it.
 *
 * @category Layout
 */
export const PREDICTED_LAYER_OPACITY = 0.35;

/**
 * Props for {@link MapLegendKey}.
 *
 * @category Layout
 */
export interface MapLegendKeyProps {
  /** What the swatch stands for, such as "Predicted landing zone". */
  label: string;
  /** A short line, a small box or a wide ramp. */
  shape: "line" | "box" | "ramp";
  /** The swatch's colour as a CSS colour for a line, or a CSS background for a box or a ramp. */
  background: string;
  /** The words a screen reader reads for the swatch, where it says more than the label, such as "Predicted landing zone, low to high". The label is then not read twice. */
  swatchLabel?: string;
}

/**
 * One key of a map's legend: a swatch and the words for what it draws. Useful
 * for telling the operator what a mark or a colour over a map means, such as
 * the landing spread heat. Used inside {@link MapLegend}, under the Ground
 * Track map.
 *
 * @category Layout
 */
export function MapLegendKey({
  label,
  shape,
  background,
  swatchLabel,
}: Readonly<MapLegendKeyProps>) {
  return (
    <MapLegend__Key>
      <MapLegend__Swatch
        $shape={shape}
        $background={background}
        {...(swatchLabel === undefined
          ? { "aria-hidden": true }
          : { role: "img", "aria-label": swatchLabel })}
      />
      <span aria-hidden={swatchLabel === undefined ? undefined : true}>
        {label}
      </span>
    </MapLegend__Key>
  );
}

/**
 * The legend under a map: the keys for everything drawn over it, in one row
 * that wraps. Useful for keeping the map itself free of captions. Used by the
 * Ground Track widget, whose own keys and an Uplink's share it.
 *
 * @category Layout
 */
export function MapLegend({ children }: { children: ReactNode }) {
  return <MapLegend__Row data-map-legend>{children}</MapLegend__Row>;
}
