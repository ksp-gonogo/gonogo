/**
 * A moment or place along a graph's x axis, drawn as a thin vertical line with a
 * short label at its foot. Useful for showing the operator where on a trace
 * something is expected to happen, such as the start of each step of a plan.
 * Passed in the `marks` prop of {@link ChartMarks}.
 *
 * @category Graph
 */
export interface ChartMark {
  /** Unique among the marks of the graph. */
  id: string;
  /** Where the line stands, in the units of the x domain. A mark outside the domain is not drawn. */
  x: number;
  /** The short text drawn beside the line, such as a step's number. */
  label: string;
  /** What the mark is, in full: its accessible name and the words of its tip. */
  name: string;
}

/** The width one character of a mark's label takes, in pixels. */
export const MARK_CHAR_PX = 6;

/** The space between a mark's line and its label, and the least between two labels, in pixels. */
export const MARK_GAP_PX = 3;

/** One label on the plot and the lines it speaks for. */
export interface MarkCluster {
  id: string;
  /** The pixel x of each line, left to right. */
  lines: readonly number[];
  label: string;
  name: string;
  /** Where the label starts and ends, in pixels. */
  from: number;
  to: number;
}

interface Placed {
  px: number;
  mark: ChartMark;
}

/** The label of a run of marks stands right of its first line, or left of its last where it would leave the plot. */
function clusterOf(run: readonly Placed[], plotX1: number): MarkCluster {
  const label = run.map((p) => p.mark.label).join(", ");
  const width = label.length * MARK_CHAR_PX;
  const first = run[0].px;
  const last = run[run.length - 1].px;
  const right = first + MARK_GAP_PX;
  const from = right + width <= plotX1 ? right : last - MARK_GAP_PX - width;
  return {
    id: run.map((p) => p.mark.id).join(" "),
    lines: run.map((p) => p.px),
    label,
    name: run.map((p) => p.mark.name).join("; "),
    from,
    to: from + width,
  };
}

/**
 * The marks as labels that never overlap: marks too close for a label each
 * share one, which lists their labels and names in order along the axis.
 */
export function clusterMarks(
  marks: readonly ChartMark[],
  scaleX: (x: number) => number,
  xDomain: readonly [number, number],
  plotX1: number,
): MarkCluster[] {
  const lo = Math.min(...xDomain);
  const hi = Math.max(...xDomain);
  const placed = marks
    .filter((mark) => mark.x >= lo && mark.x <= hi)
    .map((mark) => ({ mark, px: scaleX(mark.x) }))
    .sort((a, b) => a.px - b.px);
  const runs: { run: Placed[]; cluster: MarkCluster }[] = [];
  for (const next of placed) {
    let run = [next];
    let cluster = clusterOf(run, plotX1);
    let before = runs[runs.length - 1];
    /* A label flipped to the left of its line can reach back over the one before, so the check repeats after every merge. */
    while (before && cluster.from < before.cluster.to + MARK_GAP_PX) {
      runs.pop();
      run = [...before.run, ...run];
      cluster = clusterOf(run, plotX1);
      before = runs[runs.length - 1];
    }
    runs.push({ run, cluster });
  }
  return runs.map((r) => r.cluster);
}
