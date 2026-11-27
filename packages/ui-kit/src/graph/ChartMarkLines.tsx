import { Tooltip } from "../Tooltip";
import type { MarkCluster } from "./chartMarks";

/** The room either side of a mark's line that the pointer finds it in, in pixels. */
const HIT_PX = 4;

/**
 * The vertical marks of a chart. Each label is a named picture the keyboard can
 * focus, and its tip opens on hover and on focus.
 */
export function ChartMarkLines({
  clusters,
  plotY0,
  plotY1,
}: {
  clusters: readonly MarkCluster[];
  plotY0: number;
  plotY1: number;
}) {
  return (
    <>
      {clusters.map((c) => {
        const left = Math.min(c.from, c.lines[0] - HIT_PX);
        const right = Math.max(c.to, c.lines[c.lines.length - 1] + HIT_PX);
        return (
          <Tooltip key={c.id} text={c.name} focusable>
            {/* biome-ignore lint/a11y/noInteractiveElementToNoninteractiveRole: a g is not interactive; it is a named picture that can be focused to read its tip */}
            <g role="img" aria-label={c.name} data-chart-mark="">
              {/* Empty, so the chart's own title is not also shown as a browser tip over the mark. */}
              <title />
              <rect
                x={left}
                y={plotY0}
                width={right - left}
                height={plotY1 - plotY0}
                fill="transparent"
              />
              {c.lines.map((x, i) => (
                <line
                  // biome-ignore lint/suspicious/noArrayIndexKey: two marks may share a pixel
                  key={i}
                  x1={x}
                  y1={plotY0}
                  x2={x}
                  y2={plotY1}
                  stroke="var(--color-text-muted)"
                  strokeWidth={1}
                />
              ))}
              {/* Outlined in the plot's ground, so a trace crossing the label does not run into it. */}
              <text
                x={c.from}
                y={plotY1 - 4}
                fill="var(--color-text-primary)"
                stroke="var(--color-surface-panel)"
                strokeWidth={3}
                paintOrder="stroke"
                fontSize={10}
              >
                {c.label}
              </text>
            </g>
          </Tooltip>
        );
      })}
    </>
  );
}
