import { createContext, type ReactNode, useContext } from "react";
import type { ChartMark } from "./chartMarks";

const ChartMarksContext = createContext<readonly ChartMark[] | undefined>(
  undefined,
);

/**
 * Props for {@link ChartMarks}. Useful for handing a graph the moments or places
 * the operator should see marked along its x axis. Taken by {@link ChartMarks}.
 *
 * @category Graph
 */
export interface ChartMarksProps {
  /** Vertical marks, in the units of the graph's x domain. */
  marks: readonly ChartMark[] | undefined;
  /** The graph the marks are drawn on. */
  children: ReactNode;
}

/**
 * Draws vertical marks, each with a short label, along the x axis of the graph
 * inside it. Useful for showing the operator where on a trace something is
 * expected to happen, such as the start of each step of a plan. Used around the
 * Flight Plan's figures and the Graph widget.
 *
 * A spatial plot draws none, and a mark outside the x domain is not drawn.
 * Marks too close for a label each share one label.
 *
 * @category Graph
 */
export function ChartMarks({ marks, children }: ChartMarksProps) {
  return (
    <ChartMarksContext.Provider value={marks}>
      {children}
    </ChartMarksContext.Provider>
  );
}

/** The marks the nearest {@link ChartMarks} gives. */
export function useChartMarks(): readonly ChartMark[] | undefined {
  return useContext(ChartMarksContext);
}
