import {
  plotColumnsOf,
  type SeriesRange,
  useSeriesReadings,
} from "@ksp-gonogo/data";
import type {
  FigureEntry,
  PlanFigureSeries,
  TopicFieldHandle,
} from "@ksp-gonogo/sitrep-sdk";
import {
  type PlanningResources,
  seriesKeyOf,
  usePlanningResources,
} from "@ksp-gonogo/sitrep-sdk";
import {
  ChartMarks,
  type ChartSeries,
  Stack,
  UnframedGraph,
} from "@ksp-gonogo/ui-kit";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { paletteColor } from "../Graph/palette";
import type { PlanPhase } from "./phases";
import { chartMarksAt, usePlanStepMarks } from "./stepMarks";

/** Every entry of one subject drawn as one chart: their lines together, on the axes the first entry that names a unit gives. */
export interface MergedFigure {
  subject: string;
  series: readonly PlanFigureSeries[];
  unit?: string;
  secondaryUnit?: string;
  /** The mod the figure's first entry came from, absent for core's own. */
  source?: string;
  /** The compact readout the figure asks for at the end of its step's row, from the first entry that asks. */
  row?: FigureEntry["row"];
}

/** The entries grouped by subject in the order each subject first appears. */
export function mergeFigures(
  entries: readonly FigureEntry[],
): readonly MergedFigure[] {
  const bySubject = new Map<string, MergedFigure>();
  for (const entry of entries) {
    const held = bySubject.get(entry.subject);
    if (!held) {
      bySubject.set(entry.subject, {
        subject: entry.subject,
        series: [...entry.series],
        unit: entry.unit,
        secondaryUnit: entry.secondaryUnit,
        source: entry.source,
        row: entry.row,
      });
      continue;
    }
    bySubject.set(entry.subject, {
      ...held,
      series: [...held.series, ...entry.series],
      unit: held.unit ?? entry.unit,
      secondaryUnit: held.secondaryUnit ?? entry.secondaryUnit,
      row: held.row ?? entry.row,
    });
  }
  return [...bySubject.values()];
}

/** The tint of the step at `index` of the plan, behind a chart and on the strip above it. */
export function stepTint(index: number): string {
  return paletteColor(index);
}

const SECONDS_PER_MINUTE = 60;

/** One fixed-window read of a field, handed up as the figures a chart draws. */
function Feed({
  handle,
  windowSec,
  endUt,
  onData,
}: {
  handle: TopicFieldHandle;
  windowSec: number;
  endUt: number;
  onData: (key: string, data: SeriesRange<number>) => void;
}) {
  const readings = useSeriesReadings(handle, windowSec, endUt);
  const key = seriesKeyOf(handle);
  useEffect(() => {
    onData(key, plotColumnsOf(readings));
  }, [readings, key, onData]);
  return null;
}

function handlesOf(series: PlanFigureSeries): readonly TopicFieldHandle[] {
  return series.derive ? series.derive.inputs : [series.source];
}

/** A line's samples as minutes into the prediction against its figure, or `undefined` while a field has no samples. */
function samplesOf(
  series: PlanFigureSeries,
  data: ReadonlyMap<string, SeriesRange<number>>,
  startUt: number,
): ChartSeries["data"] | undefined {
  const minutes = (t: readonly number[]) =>
    t.map((x) => (x - startUt) / SECONDS_PER_MINUTE);
  if (!series.derive) {
    const read = data.get(seriesKeyOf(series.source));
    if (!read || read.t.length === 0) return undefined;
    return {
      x: minutes(read.t),
      y: [...read.v],
      ...(read.spread ? { spread: read.spread } : {}),
    };
  }
  const [a, b] = series.derive.inputs.map((h) => data.get(seriesKeyOf(h)));
  if (!a || !b || a.t.length === 0) return undefined;
  const scale = series.derive.scale ?? 1;
  const n = Math.min(a.t.length, b.t.length);
  const y: number[] = [];
  for (let i = 0; i < n; i++) {
    const figure =
      series.derive.op === "ratio"
        ? (a.v[i] / b.v[i]) * scale
        : (a.v[i] - b.v[i]) * scale;
    y.push(Number.isFinite(figure) ? figure : Number.NaN);
  }
  return { x: minutes(a.t.slice(0, n)), y };
}

/**
 * Reads every field a figure's lines need over `from` to `to`. `feeds` is the
 * invisible readers to render beside the chart, and `data` what they have read
 * so far, by field.
 */
export function useFigureFeed(
  figure: Pick<MergedFigure, "series">,
  from: number,
  to: number,
): {
  data: ReadonlyMap<string, SeriesRange<number>>;
  feeds: React.ReactNode;
} {
  const [data, setData] = useState<ReadonlyMap<string, SeriesRange<number>>>(
    new Map(),
  );
  const onData = useCallback((key: string, next: SeriesRange<number>) => {
    setData((prev) => {
      if (prev.get(key) === next) return prev;
      const updated = new Map(prev);
      updated.set(key, next);
      return updated;
    });
  }, []);
  const handles = useMemo(() => {
    const seen = new Map<string, TopicFieldHandle>();
    for (const s of figure.series) {
      for (const h of handlesOf(s)) seen.set(seriesKeyOf(h), h);
    }
    return [...seen.values()];
  }, [figure.series]);
  const feeds = handles.map((h) => (
    <Feed
      key={seriesKeyOf(h)}
      handle={h}
      windowSec={Math.max(1, to - from)}
      endUt={to}
      onData={onData}
    />
  ));
  return { data, feeds };
}

/** A line's plotted figures over a stretch, in minutes into the prediction. */
export function figureSamples(
  series: PlanFigureSeries,
  data: ReadonlyMap<string, SeriesRange<number>>,
  startUt: number,
): ChartSeries["data"] | undefined {
  return samplesOf(series, data, startUt);
}

const RESOURCE_AMOUNT = /^resources\.([^.]+)\.current$/;

/**
 * The range a resource's line is drawn as, as a band over the moments the
 * prediction's two ends of a figure part on it, or `undefined` for a line that
 * is not a resource's amount or whose resource never parts. The predicted
 * frames carry no one figure for such a resource from then on, so the band is
 * the whole of what the chart can say of it.
 */
export function rangeBandOf(
  series: PlanFigureSeries,
  resources: PlanningResources | undefined,
  startUt: number,
  window: readonly [number, number],
): ChartSeries["data"] | undefined {
  const { field } = series.source;
  if (series.derive || series.source.topic !== "vessel.resources" || !field)
    return undefined;
  const name = RESOURCE_AMOUNT.exec(field)?.[1];
  if (name === undefined) return undefined;
  const x: number[] = [];
  const y: number[] = [];
  const y2: number[] = [];
  /* The series is straight lines between its entries, so where a line crosses an edge of the window the band is read there too, and a window between two entries still has its band. */
  let before: { minutes: number; low: number; high: number } | undefined;
  const edge = (
    a: { minutes: number; low: number; high: number },
    b: { minutes: number; low: number; high: number },
    at: number,
  ) => {
    const share = (at - a.minutes) / (b.minutes - a.minutes);
    x.push(at);
    y.push(a.low + (b.low - a.low) * share);
    y2.push(a.high + (b.high - a.high) * share);
  };
  for (const sample of resources?.samples ?? []) {
    const held = sample.amounts[name];
    const minutes = (sample.ut - startUt) / SECONDS_PER_MINUTE;
    if (held?.low === undefined || held.high === undefined) {
      before = undefined;
      continue;
    }
    const here = { minutes, low: held.low, high: held.high };
    if (before && before.minutes < window[0] && minutes > window[0])
      edge(before, here, window[0]);
    if (minutes >= window[0] && minutes <= window[1]) {
      x.push(minutes);
      y.push(held.low);
      y2.push(held.high);
    }
    if (before && before.minutes < window[1] && minutes > window[1])
      edge(before, here, window[1]);
    before = here;
  }
  return x.some((_, i) => y[i] !== y2[i]) ? { x, y, y2 } : undefined;
}

/** Whether a line holds one figure throughout, to within a part in a thousand of its size. */
export function isFlat(line: Pick<ChartSeries, "data">): boolean {
  const y = line.data.y.filter(Number.isFinite);
  if (y.length < 2) return false;
  const low = Math.min(...y);
  const high = Math.max(...y);
  return high - low <= Math.max(Math.abs(low), Math.abs(high)) * 0.001;
}

/** The lines' colours, by their place among the chart's lines, unless an entry sets one. */
function colourOf(series: PlanFigureSeries, index: number): string {
  return series.color ?? paletteColor(index);
}

/**
 * The names of a chart's lines in a row, each beside a short stroke in its
 * colour, dashed where the line is. Used above each Flight Plan figure in
 * place of a legend drawn over the plot.
 */
export function FigureLegend({
  series,
}: {
  series: readonly Pick<ChartSeries, "id" | "label" | "color" | "dashed">[];
}) {
  return (
    <ul aria-label="Lines" style={LEGEND}>
      {series.map((s) => (
        <li key={s.id} style={{ ...LEGEND_ITEM, color: s.color }}>
          <svg width="16" height="6" aria-hidden="true">
            <line
              x1="0"
              y1="3"
              x2="16"
              y2="3"
              stroke="currentColor"
              strokeWidth="2"
              strokeDasharray={s.dashed ? "3 2" : undefined}
            />
          </svg>
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/** One stretch of a step strip: the steps it covers and the room it takes. */
export interface StripSegment {
  from: number;
  to: number;
  /** The steps' names, in plan order, the thin ones first. */
  labels: readonly string[];
  /** The tint of the step that closed the segment. */
  tint: string;
}

/** Room one character of the strip's type takes, in pixels. */
const STRIP_CHAR_PX = 7;
/** Room a label needs beyond its characters, in pixels. */
const STRIP_PAD_PX = 12;

/**
 * Lays the steps along a strip `widthPx` wide over `domain`. A step too thin
 * to hold its own name joins the step after it, so the name stands over both,
 * and one thin at the end joins the step before it. Each segment keeps the
 * game time it covers, so the strip still lines up with the chart under it.
 */
export function foldPhases(
  phases: readonly PlanPhase[],
  domain: readonly [number, number],
  widthPx: number,
): StripSegment[] {
  const span = domain[1] - domain[0];
  if (span <= 0 || widthPx <= 0) return [];
  const segments: StripSegment[] = [];
  let pending: { from: number; labels: string[] } | undefined;
  phases.forEach((phase, index) => {
    const px = ((phase.to - phase.from) / span) * widthPx;
    pending = {
      from: pending?.from ?? phase.from,
      labels: [...(pending?.labels ?? []), phase.label],
    };
    if (px >= phase.label.length * STRIP_CHAR_PX + STRIP_PAD_PX) {
      segments.push({
        from: pending.from,
        to: phase.to,
        labels: pending.labels,
        tint: stepTint(index),
      });
      pending = undefined;
    }
  });
  const lastPhase = phases[phases.length - 1];
  if (!pending || !lastPhase) return segments;
  const last = segments[segments.length - 1];
  if (last) {
    segments[segments.length - 1] = {
      ...last,
      to: lastPhase.to,
      labels: [...last.labels, ...pending.labels],
    };
    return segments;
  }
  segments.push({
    from: pending.from,
    to: lastPhase.to,
    labels: pending.labels,
    tint: stepTint(phases.length - 1),
  });
  return segments;
}

/** Where the plot's own area sits inside its container, in pixels from each side. */
export interface Insets {
  left: number;
  right: number;
  width: number;
}

/** Measures the plot area the chart draws, so a strip above it lines up to its edges whatever the tick labels' width. */
export function usePlotInsets(container: React.RefObject<HTMLElement>) {
  const [insets, setInsets] = useState<Insets | undefined>(undefined);
  /* The container may be drawn only after a first render that returned early, so each render looks for it, and watches it once it is there. */
  const watched = useRef<{ el: HTMLElement; stop: () => void } | undefined>(
    undefined,
  );
  useLayoutEffect(() => {
    const el = container.current;
    if (watched.current?.el === el) return;
    watched.current?.stop();
    watched.current = undefined;
    if (!el) return;
    const measure = () => {
      const area = el.querySelector("[data-plot-area]");
      if (!area) return;
      const box = el.getBoundingClientRect();
      const plot = area.getBoundingClientRect();
      const next = {
        left: Math.round(plot.left - box.left),
        right: Math.round(box.right - plot.right),
        width: Math.round(plot.width),
      };
      setInsets((prev) =>
        prev &&
        prev.left === next.left &&
        prev.right === next.right &&
        prev.width === next.width
          ? prev
          : next,
      );
    };
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(el);
    /* The chart draws its plot after it has measured its own box, so the plot appears in the container a moment after the container does, and moves when its tick labels change width. */
    const drawn = new MutationObserver(measure);
    drawn.observe(el, {
      childList: true,
      subtree: true,
      attributes: true,
      characterData: true,
    });
    watched.current = {
      el,
      stop: () => {
        resized.disconnect();
        drawn.disconnect();
      },
    };
  });
  useLayoutEffect(
    () => () => {
      watched.current?.stop();
      watched.current = undefined;
    },
    [],
  );
  return insets;
}

/**
 * The plan's steps along a chart's time axis, as a strip above the plot, each
 * stretch in the tint its band takes behind the lines. Used above the
 * whole-plan figures of the Flight Plan.
 */
export function StepStrip({
  phases,
  domain,
  startUt,
  insets,
}: {
  phases: readonly PlanPhase[];
  /** The chart's time axis, in minutes into the prediction. */
  domain: readonly [number, number];
  startUt: number;
  insets: Pick<Insets, "left" | "right" | "width"> | undefined;
}) {
  const inMinutes = useMemo(
    () =>
      phases.map((p) => ({
        ...p,
        from: (p.from - startUt) / SECONDS_PER_MINUTE,
        to: (p.to - startUt) / SECONDS_PER_MINUTE,
      })),
    [phases, startUt],
  );
  const segments = foldPhases(inMinutes, domain, insets?.width ?? 0);
  const span = domain[1] - domain[0] || 1;
  return (
    <ol
      aria-label="Steps"
      style={{
        ...STRIP,
        marginLeft: insets?.left ?? 0,
        marginRight: insets?.right ?? 0,
      }}
    >
      {segments.map((seg, i) => (
        <li
          key={`${seg.from}-${seg.labels.join()}`}
          style={{
            ...STRIP_SEGMENT,
            left: `${((seg.from - domain[0]) / span) * 100}%`,
            width: `${((seg.to - seg.from) / span) * 100}%`,
            background: `color-mix(in srgb, ${seg.tint} 20%, transparent)`,
            borderLeftColor: seg.tint,
            /* Nothing stands after the last segment, so a name longer than its step runs on into the empty strip. */
            ...(i === segments.length - 1 ? { overflow: "visible" } : {}),
          }}
        >
          {seg.labels.join(", ")}
        </li>
      ))}
    </ol>
  );
}

/**
 * A tint behind the lines for each step of the plan, from the least to the
 * greatest figure of the primary lines, so a step reads as a stretch of the
 * chart. Used by every whole-plan figure, so charts of different sources tint
 * the steps alike.
 */
export function stepBands(
  phases: readonly PlanPhase[],
  lines: readonly ChartSeries[],
  startUt: number,
): ChartSeries[] {
  return phases.flatMap((phase, i) => {
    const primary = lines.filter((l) => l.axis === "primary");
    const values = primary.flatMap((l) => l.data.y).filter(Number.isFinite);
    if (values.length === 0) return [];
    return [
      {
        id: `step-${phase.stepId}`,
        label: phase.label,
        axis: "primary" as const,
        color: stepTint(i),
        type: "band" as const,
        fillOpacity: 0.09,
        data: {
          x: [
            (phase.from - startUt) / SECONDS_PER_MINUTE,
            (phase.to - startUt) / SECONDS_PER_MINUTE,
          ],
          y: [Math.min(...values), Math.min(...values)],
          y2: [Math.max(...values), Math.max(...values)],
        },
      },
    ];
  });
}

/** What a figure's chart draws over a stretch of the prediction, and the invisible readers that feed it. */
function useFigureLines(
  figure: MergedFigure,
  from: number,
  to: number,
  startUt: number,
) {
  const { data, feeds } = useFigureFeed(figure, from, to);
  const resources = usePlanningResources();
  const lines = figure.series.flatMap((s, i): ChartSeries[] => {
    const samples = samplesOf(s, data, startUt);
    if (!samples) return [];
    return [
      {
        id: s.id,
        label: s.label,
        axis: s.axis ?? "primary",
        color: colourOf(s, i),
        dashed: s.dashed,
        data: samples,
      },
    ];
  });
  const domain: [number, number] = [
    (from - startUt) / SECONDS_PER_MINUTE,
    (to - startUt) / SECONDS_PER_MINUTE,
  ];
  const ranges = figure.series.flatMap((s, i): ChartSeries[] => {
    const span = rangeBandOf(s, resources, startUt, domain);
    return span
      ? [
          {
            id: `${s.id}-range`,
            label: s.label,
            axis: s.axis ?? "primary",
            color: colourOf(s, i),
            type: "band" as const,
            fillOpacity: 0.25,
            data: span,
          },
        ]
      : [];
  });
  /* A chart whose every line holds one figure has nothing to read, so it is left out. */
  const draws = ranges.length > 0 || (lines.length > 0 && !lines.every(isFlat));
  return { lines, ranges, domain, feeds, draws };
}

/**
 * Tells `onDraws` whether a figure's chart has anything to draw over a
 * stretch of the prediction, and again each time that changes. Draws nothing
 * itself.
 */
export function FigureDraws({
  figure,
  from,
  to,
  startUt,
  onDraws,
}: {
  figure: MergedFigure;
  from: number;
  to: number;
  startUt: number;
  onDraws: (subject: string, draws: boolean) => void;
}) {
  const { feeds, draws } = useFigureLines(figure, from, to, startUt);
  const { subject } = figure;
  useEffect(() => {
    onDraws(subject, draws);
  }, [subject, draws, onDraws]);
  return <>{feeds}</>;
}

/**
 * One merged figure drawn over a stretch of the prediction: its lines against
 * minutes into the prediction, a row of names above, no title and no frame.
 * The spread across a prediction's runs is shaded behind each line that has
 * one. Given `phases`, a strip of the steps stands above the plot and each
 * step is tinted behind the lines. Given `highlight` in their place, that one
 * step is tinted and no strip is drawn. Used by a step's detail and by the
 * whole-plan tabs of the Flight Plan.
 */
export function FigureChart({
  figure,
  from,
  to,
  startUt,
  phases,
  highlight,
  height = 120,
  yGutter,
}: {
  figure: MergedFigure;
  /** The game time the chart's axis begins at. */
  from: number;
  /** The game time the chart's axis ends at. */
  to: number;
  /** The game time the prediction began, which the axis counts minutes from. */
  startUt: number;
  phases?: readonly PlanPhase[];
  /** One step whose stretch is tinted behind the lines, with no strip above the plot. */
  highlight?: PlanPhase;
  height?: number;
  /** The least width of the plot's left margin, so charts stacked over one time axis share their plot edges. */
  yGutter?: number;
}) {
  const { lines, ranges, domain, feeds, draws } = useFigureLines(
    figure,
    from,
    to,
    startUt,
  );
  const container = useRef<HTMLDivElement>(null);
  const insets = usePlotInsets(container);
  const stepMarks = usePlanStepMarks();
  const bands = stepBands(
    phases ?? (highlight ? [highlight] : []),
    [...lines, ...ranges],
    startUt,
  );
  if (!draws) return <>{feeds}</>;
  return (
    <Stack gap="related-dense">
      {feeds}
      <FigureLegend series={lines} />
      {phases && phases.length > 0 ? (
        <StepStrip
          phases={phases}
          domain={domain}
          startUt={startUt}
          insets={insets}
        />
      ) : null}
      <div ref={container} style={{ height, width: "100%" }}>
        <ChartMarks
          marks={chartMarksAt(
            stepMarks,
            (ut) => (ut - startUt) / SECONDS_PER_MINUTE,
          )}
        >
          <UnframedGraph
            series={[...bands, ...ranges, ...lines]}
            xKind="value"
            xDomain={domain}
            xUnit="min"
            yAxisLabel={figure.unit}
            ySecondaryAxisLabel={figure.secondaryUnit}
            chrome="bare"
            legend="none"
            yGutter={yGutter}
            height={height}
          />
        </ChartMarks>
      </div>
    </Stack>
  );
}

const LEGEND: CSSProperties = {
  display: "flex",
  flexWrap: "wrap",
  gap: "var(--gap-related-dense) var(--gap-related)",
  margin: 0,
  padding: 0,
  listStyle: "none",
  fontSize: "var(--font-size-sm)",
};

const LEGEND_ITEM: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: "var(--gap-related-compact)",
};

const STRIP: CSSProperties = {
  position: "relative",
  height: "1.5rem",
  margin: 0,
  padding: 0,
  listStyle: "none",
};

const STRIP_SEGMENT: CSSProperties = {
  position: "absolute",
  height: "100%",
  paddingLeft: "var(--gap-related-compact)",
  overflow: "hidden",
  borderLeft: "var(--border-width-strong) solid",
  fontSize: "var(--font-size-xs)",
  lineHeight: "var(--line-height-flush)",
  display: "flex",
  alignItems: "center",
  whiteSpace: "nowrap",
  textOverflow: "ellipsis",
};
