import type {
  DataKeyMeta,
  SeriesRange,
  SeriesTimeBasis,
} from "@ksp-gonogo/data";
import { plotColumnsOf, useTopicFieldCatalog } from "@ksp-gonogo/data";
import { useTelemetryStoreOptional } from "@ksp-gonogo/sitrep-client";
import { type PlotLayer, seriesKeyOf } from "@ksp-gonogo/sitrep-sdk";
import {
  ChartMarks,
  type ChartSeries,
  Graph,
  type GraphThreshold,
  getSizeBucket,
  type ReadoutRoom,
  type ReferenceCurve,
  Text,
  utXTickFormat,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { chartMarksAt, NO_MARKS } from "../FlightPlan/stepMarks";
import { usePlanStepSpans } from "../FlightPlan/stepSpans";
import {
  computeXDomain,
  constantRatioDomain,
  resolveAxes,
  timeWindowDomain,
  withDefaults,
} from "./axes";
import { axisTitle, yAxisTitle } from "./axisTitles";
import { GraphFetchers } from "./GraphFetchers";
import { GraphReadout } from "./GraphReadout";
import {
  computeFullTitle,
  computeUnitsLabel,
  resolvePanelTitle,
} from "./header";
import { cutAtLeftEdge } from "./leftEdge";
import { buildLiveSeries } from "./liveSeries";
import { type PlannedFlight, PlanStepFeed } from "./PlanStepFeed";
import { formatNumericTick } from "./ticks";
import type { ComputedSeries, GraphVariant, GraphViewConfig } from "./types";

const NO_SERIES = new Map<string, SeriesRange<number>>();

export type {
  PresentPoint,
  ReadoutRoom,
  ReferenceCurve,
} from "@ksp-gonogo/ui-kit";

export interface GraphViewProps {
  config: GraphViewConfig | undefined;
  /** Lines across the plot, each at a quantity in its axis's unit. */
  thresholds?: readonly GraphThreshold[];
  referenceCurves?: ReadonlyArray<ReferenceCurve>;
  /** Overrides the panel header, which otherwise names the plotted units. */
  title?: string;
  emptyState?: string;
  /** Forwarded to `panelAside`. Not for a stream-status badge: the panel already renders one. */
  headerActions?: ReactNode;
  /** Everything drawn on the plot beyond its series, in the plot's own data space. */
  layers?: readonly PlotLayer[];
  /** Series the widget computed, each with the metadata a schema entry would give it; a series whose `key` appears here is drawn from `data` and never fetched. */
  computedSeries?: readonly ComputedSeries[];
  /** Drop the panel chrome and render the framed chart alone, for a plot composed inside another widget's layout. */
  chrome?: "panel" | "bare";
  /** The size of the plot inside its frame, in whole pixels, for a caller that moves the frame itself. Measured where absent. */
  plotSize?: { width: number; height: number };
  /** Names what the chart is, before its layers add their own clauses. Only read while `chrome` is `"bare"`. */
  "aria-label"?: string;
  /** Widget grid size, which resolves the `"auto"` display variant. */
  w?: number;
  h?: number;
  /** What the chart cannot show ("plotting trace only"). The kit places it: over an empty plot with room, beside a wide short one, below the rest. */
  notice?: ReactNode;
  /** Names each axis from the series drawn on it and the field on x, where the config gives no name. For a plot whose series the operator picked. */
  deriveAxisTitles?: boolean;
  /**
   * Figures the plot shows about the present, as one fixed card. Where the plot
   * has measured room for it, the card takes a column beside the plot, inside
   * its frame. Where it does not, the card stands over the plot in a corner no
   * trace, line or legend chip crosses, and where no corner is clear it is not
   * drawn.
   */
  plotReadout?: ReactNode | ((room: ReadoutRoom) => ReactNode);
}

/** Referentially stable, so an unlayered chart does not remount its layer renderer every render. */
const EMPTY_LAYERS: readonly PlotLayer[] = Object.freeze([]);

export function GraphView({
  config,
  thresholds,
  referenceCurves,
  title,
  emptyState = "Configure series to begin graphing",
  headerActions,
  layers: ownLayers,
  computedSeries,
  chrome = "panel",
  plotSize,
  "aria-label": ariaLabel,
  w,
  h,
  notice,
  plotReadout,
  deriveAxisTitles,
}: GraphViewProps) {
  const series = useMemo(
    () => (config?.series ?? []).map(withDefaults),
    [config?.series],
  );
  const layers = ownLayers ?? EMPTY_LAYERS;

  const windowSec = config?.windowSec ?? 300;
  const xSource = config?.x;
  const xKey = xSource ? seriesKeyOf(xSource) : undefined;
  const xPinned = config?.xDomain !== undefined;
  const xIsTime = !xPinned && xKey === undefined;

  const catalog = useTopicFieldCatalog();
  const metaMap = useMemo(() => {
    const map = new Map<string, DataKeyMeta>(catalog.map((k) => [k.key, k]));
    for (const c of computedSeries ?? []) map.set(c.meta.key, c.meta);
    return map;
  }, [catalog, computedSeries]);
  const xMeta =
    xKey === undefined || xPinned ? null : (metaMap.get(xKey) ?? null);
  const axes = resolveAxes(series, metaMap);

  const units = useMemo(
    () =>
      title !== undefined
        ? ""
        : computeUnitsLabel(series, metaMap, axes, xIsTime, xMeta, xKey ?? ""),
    [title, series, metaMap, axes, xIsTime, xMeta, xKey],
  );

  const fullTitle = useMemo(
    () => (title !== undefined ? undefined : computeFullTitle(series, metaMap)),
    [title, series, metaMap],
  );

  const requestedVariant: GraphVariant = config?.variant ?? "auto";
  const hasReferenceCurves = !!referenceCurves && referenceCurves.length > 0;
  const sizeBucket = getSizeBucket(w, h);
  const canReadout =
    series.length === 1 && !hasReferenceCurves && layers.length === 0;
  // At `small` the chart's axes and legend squash enough that a number and sparkline read better.
  const autoShouldReadout = sizeBucket === "tiny" || sizeBucket === "small";
  function resolveVariant(): "chart" | "readout" {
    if (!canReadout) return "chart";
    if (requestedVariant === "readout") return "readout";
    if (requestedVariant === "auto" && autoShouldReadout) return "readout";
    return "chart";
  }
  const resolvedVariant = resolveVariant();

  /* Filled a render late, by the fetchers below, so what one run of the game gave is not read as the next one's. */
  const store = useTelemetryStoreOptional();
  const [fetched, setFetched] = useState({ store, data: NO_SERIES });
  const fetchedData = fetched.store === store ? fetched.data : NO_SERIES;
  const seriesData = useMemo(() => {
    if (!computedSeries?.length) return fetchedData;
    const merged = new Map(fetchedData);
    for (const c of computedSeries)
      merged.set(c.meta.key, plotColumnsOf(c.data));
    return merged;
  }, [fetchedData, computedSeries]);
  const computedKeys = useMemo(
    () => new Set((computedSeries ?? []).map((c) => c.meta.key)),
    [computedSeries],
  );
  const [xData, setXData] = useState<SeriesRange<number>>({ t: [], v: [] });
  const planning = usePlanStepSpans() !== undefined;
  const [stepMarks, setStepMarks] = useState(NO_MARKS);
  const [plannedFlight, setPlannedFlight] = useState<PlannedFlight>();
  /* A prediction is known from end to end, so a time plot of one shows all of it, and the cursor is a mark on it rather than its right edge. */
  const flight = planning && xIsTime ? plannedFlight : undefined;

  // Clear stale X buffer when the X key changes or the game restarts; otherwise the first frame after pairs new Y against the previous values.
  // biome-ignore lint/correctness/useExhaustiveDependencies: xKey and store are triggers, not reads inside the body
  useEffect(() => {
    setXData({ t: [], v: [] });
  }, [xKey, store]);

  const handleData = useCallback(
    (key: string, data: SeriesRange<number>) => {
      setFetched((prev) => {
        const next = new Map(prev.store === store ? prev.data : NO_SERIES);
        next.set(key, data);
        return { store, data: next };
      });
    },
    [store],
  );

  const handleXData = useCallback((_key: string, data: SeriesRange<number>) => {
    setXData(data);
  }, []);

  const hasThirdUnit = (() => {
    const units = series.map(
      (c) => metaMap.get(seriesKeyOf(c.source))?.unit ?? "raw",
    );
    return new Set(units).size > 2;
  })();

  const liveSeries: ChartSeries[] = buildLiveSeries(
    series,
    metaMap,
    seriesData,
    axes,
    xIsTime,
    xData,
  );

  const extraFetches = series.flatMap((cfg) =>
    cfg.type === "band" && cfg.high ? [cfg.high] : [],
  );

  const reckonedWindowEnd = series.reduce<number | undefined>(
    (furthest, cfg) => {
      const raw = seriesData.get(seriesKeyOf(cfg.source));
      const end = raw?.windowEndAt;
      if (end === undefined) return furthest;
      return furthest === undefined || end > furthest ? end : furthest;
    },
    undefined,
  );

  // The clock the samples are stamped against, as the fetcher declared it; the first series with samples decides.
  const timeBasis: SeriesTimeBasis =
    series
      .map((cfg) => seriesData.get(seriesKeyOf(cfg.source)))
      .find((range) => range !== undefined && range.t.length > 0)?.basis ??
    "wall-ms";

  function ratioDomainOn(side: "primary" | "secondary") {
    const idx = series.flatMap((_, i) => (axes[i] === side ? [i] : []));
    return constantRatioDomain(
      idx.map((i) => plottedSeries[i]),
      idx.map((i) => metaMap.get(seriesKeyOf(series[i].source))?.unit),
    );
  }

  function resolveXDomain(): [number, number] {
    if (xPinned) return config?.xDomain as [number, number];
    if (flight) return [flight.start, flight.end];
    if (xIsTime)
      return timeWindowDomain(
        liveSeries,
        windowSec,
        reckonedWindowEnd,
        timeBasis,
      );
    return computeXDomain(xData.v as number[], referenceCurves ?? [], layers);
  }
  const xDomain = resolveXDomain();
  /* A predicted flight has no present at its newest point, so passing a limit anywhere along it counts. */
  const drawnThresholds = planning
    ? thresholds?.map((line) =>
        line.kind === "limit" ? { ...line, judgedBy: "any" as const } : line,
      )
    : thresholds;
  const drawnLayers: readonly PlotLayer[] | undefined = flight
    ? [
        ...layers,
        {
          kind: "rule",
          id: "timeline-cursor",
          along: "x",
          value: flight.at,
          label: utXTickFormat(flight.at, [flight.start, flight.end]),
          tone: "info",
          description: "marker at the timeline cursor",
        },
      ]
    : ownLayers;
  const plottedSeries = xIsTime
    ? cutAtLeftEdge(liveSeries, xDomain[0])
    : liveSeries;

  function resolveXTickFormat():
    | ((
        value: number,
        domain: readonly [number, number],
        ticks?: readonly number[],
      ) => string)
    | undefined {
    if (xIsTime) return timeBasis === "ut-seconds" ? utXTickFormat : undefined;
    // A pinned axis with a unit is written by the graph's own unit ladder.
    if (xPinned && config?.xUnit) return undefined;
    return (v: number) => formatNumericTick(v, xMeta?.unit);
  }
  const xTickFormat = resolveXTickFormat();
  // The crosshair's heading writes the x with the same unit vocabulary as the rest of the chart: a symbol after a space, at the kit's own precision.
  const xReadUnit = xPinned ? config?.xUnit : xMeta?.unit;
  const xReadFormat =
    xIsTime || !xReadUnit || xReadUnit === "raw"
      ? undefined
      : (v: number) => {
          try {
            return writeQuantity({ magnitude: v, unit: xReadUnit });
          } catch {
            return formatNumericTick(v, xReadUnit);
          }
        };

  const hasSamples = series.some(
    (cfg) => (seriesData.get(seriesKeyOf(cfg.source))?.t.length ?? 0) > 0,
  );
  /*
   * "Waiting" is a state of never having heard from the series. A window that
   * empties after samples (the craft landed and the topic went quiet) is an
   * empty plot, and the latch is per set of series and per run of the game, so
   * reconfiguring or restarting the game starts waiting again.
   */
  const seriesIdentity = series.map((cfg) => seriesKeyOf(cfg.source)).join("|");
  const heard = useRef({ identity: seriesIdentity, store, any: false });
  if (
    heard.current.identity !== seriesIdentity ||
    heard.current.store !== store
  ) {
    heard.current = { identity: seriesIdentity, store, any: false };
  }
  if (hasSamples) heard.current.any = true;
  const awaitingData =
    notice === undefined &&
    series.length > 0 &&
    !hasSamples &&
    !heard.current.any;

  const derive = deriveAxisTitles === true;
  const xAxisTitle = axisTitle(
    config?.xLabel ?? (derive ? (xIsTime ? "Time" : xMeta?.label) : undefined),
    xIsTime ? undefined : (config?.xUnit ?? xMeta?.unit),
  );
  const yAxisLabel = yAxisTitle({
    axis: "primary",
    series,
    axes,
    metaMap,
    name: config?.yLabel,
    unit: config?.yUnit,
    derive,
  });
  const ySecondaryAxisLabel = yAxisTitle({
    axis: "secondary",
    series,
    axes,
    metaMap,
    name: undefined,
    unit: undefined,
    derive,
  });

  if (resolvedVariant === "readout") {
    const cfg = series[0];
    const key = seriesKeyOf(cfg.source);
    return (
      <GraphReadout
        title={title}
        headerActions={headerActions}
        cfg={cfg}
        meta={metaMap.get(key)}
        raw={seriesData.get(key) ?? { t: [], v: [] }}
        needsFetch={!computedKeys.has(key)}
        windowSec={windowSec}
        onData={handleData}
      />
    );
  }

  return (
    <ChartMarks
      marks={
        planning && xIsTime && timeBasis === "ut-seconds"
          ? chartMarksAt(stepMarks, (ut) => ut)
          : undefined
      }
    >
      <Graph
        chrome={chrome}
        plotSize={plotSize}
        title={resolvePanelTitle(title, units, fullTitle)}
        headerActions={headerActions}
        series={plottedSeries}
        xDomain={xDomain}
        xTickFormat={xTickFormat}
        xReadFormat={xReadFormat}
        xUnit={xPinned && !xIsTime ? config?.xUnit : undefined}
        yUnit={config?.yUnit}
        yDomainPrimary={config?.yDomainPrimary ?? ratioDomainOn("primary")}
        yDomainSecondary={
          config?.yDomainSecondary ?? ratioDomainOn("secondary")
        }
        yScalePrimary={config?.yScalePrimary}
        yScaleSecondary={config?.yScaleSecondary}
        thresholds={drawnThresholds}
        referenceCurves={referenceCurves}
        layers={drawnLayers}
        xKind={xIsTime ? "time" : "value"}
        xAxisLabel={xAxisTitle}
        yAxisLabel={yAxisLabel}
        ySecondaryAxisLabel={ySecondaryAxisLabel}
        aria-label={ariaLabel}
        hideXAxis={config?.hideXAxis}
        spatial={config?.spatial}
        gridScale={config?.gridScale}
        notice={awaitingData ? "Waiting for data..." : notice}
        emptyState={emptyState}
        footer={
          hasThirdUnit ? (
            <Text tone="warn">Add explicit axes to plot 3+ units</Text>
          ) : undefined
        }
        plotReadout={plotReadout}
      >
        {planning && xIsTime ? (
          <PlanStepFeed onMarks={setStepMarks} onFlight={setPlannedFlight} />
        ) : null}
        <GraphFetchers
          series={series.filter(
            (cfg) => !computedKeys.has(seriesKeyOf(cfg.source)),
          )}
          extraFetches={extraFetches}
          xFetch={xPinned ? undefined : xSource}
          windowSec={flight ? flight.end - flight.start : windowSec}
          endUt={flight?.end}
          leadIn={xIsTime}
          onData={handleData}
          onXData={handleXData}
        />
      </Graph>
    </ChartMarks>
  );
}
