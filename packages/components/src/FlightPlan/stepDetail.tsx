import {
  usePlanningApexAltitude,
  usePlanningContacts,
  usePlanningDevices,
  usePlanningStartUt,
  usePlanningStepReasons,
} from "@ksp-gonogo/core";
import type { StepMeterEntry } from "@ksp-gonogo/sitrep-sdk";
import {
  DataLine,
  DataLineGroup,
  HeadedGroup,
  NULL_DISPLAY,
  Sparkline,
  Stack,
  Text,
  Tooltip,
  VisuallyHidden,
  writeQuantity,
} from "@ksp-gonogo/ui-kit";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useFigureSlot } from "./figureSlots";
import {
  FigureChart,
  FigureDraws,
  figureSamples,
  type MergedFigure,
  mergeFigures,
  useFigureFeed,
} from "./figures";
import { progressToward } from "./format";
import {
  type PlanPhase,
  predictionSpan,
  stepWindow,
  usePredictionEndUt,
} from "./phases";
import type { PlanStep } from "./plan";

/** Whether an entry addressed to `step` is for a step of this kind. */
function addressedTo(step: string | readonly string[], kind: string): boolean {
  return (
    step === "*" ||
    (typeof step === "string" ? step === kind : step.includes(kind))
  );
}

/** The figures contributed to a step kind, merged by subject, core's own first and then each mod's in the order they registered. */
export function useStepFigures(kind: string): readonly MergedFigure[] {
  const entries = useFigureSlot("flight-plan.step-figures");
  return useMemo(() => {
    const mine = entries.filter((e) => addressedTo(e.step, kind));
    const merged = mergeFigures(mine);
    return [...merged].sort(
      (a, b) => Number(a.source !== undefined) - Number(b.source !== undefined),
    );
  }, [entries, kind]);
}

/**
 * The charts contributed to a step kind, split by whether any entry names the
 * kind. One addressed to every step alone, such as a mod's supplies, may have
 * nothing to draw over a given step.
 */
function useStepCharts(kind: string): {
  named: readonly MergedFigure[];
  everyStep: readonly MergedFigure[];
} {
  const entries = useFigureSlot("flight-plan.step-figures");
  const figures = useStepFigures(kind);
  return useMemo(() => {
    const subjects = new Set(
      entries
        .filter((e) => e.step !== "*" && addressedTo(e.step, kind))
        .map((e) => e.subject),
    );
    const charts = figures.filter((f) => !f.row?.only);
    return {
      named: charts.filter((f) => subjects.has(f.subject)),
      everyStep: charts.filter((f) => !subjects.has(f.subject)),
    };
  }, [entries, figures, kind]);
}

/** The stretch of game time a step's charts are drawn over, `undefined` for a step the prediction gives no stretch. */
function useChartWindow(phase: PlanPhase | undefined) {
  const span = predictionSpan(
    usePlanningStartUt(),
    usePredictionEndUt(),
    phase?.to,
  );
  return phase ? stepWindow(phase, span) : undefined;
}

/** The readings contributed to a step kind, core's own first. */
function useStepMeters(kind: string): readonly StepMeterEntry[] {
  const entries = useFigureSlot("flight-plan.step-meters");
  return useMemo(
    () =>
      entries
        .filter((e) => addressedTo(e.step, kind))
        .sort(
          (a, b) =>
            Number(a.source !== undefined) - Number(b.source !== undefined),
        ),
    [entries, kind],
  );
}

/** What is added to the figures under a mod's name: its charts and readings together. */
interface Group {
  source: string | undefined;
  figures: MergedFigure[];
  meters: StepMeterEntry[];
}

function groupBySource(
  figures: readonly MergedFigure[],
  meters: readonly StepMeterEntry[],
): Group[] {
  const groups = new Map<string | undefined, Group>();
  const of = (source: string | undefined) => {
    let g = groups.get(source);
    if (!g) {
      g = { source, figures: [], meters: [] };
      groups.set(source, g);
    }
    return g;
  };
  for (const f of figures) of(f.source).figures.push(f);
  for (const m of meters) of(m.source).meters.push(m);
  return [...groups.values()].sort(
    (a, b) => Number(a.source !== undefined) - Number(b.source !== undefined),
  );
}

/** What a step opens to: the groups that draw something, and what the prediction says of a step it did not reach. */
function useStepContents(
  kind: string,
  step: PlanStep | undefined,
  phase: PlanPhase | undefined,
) {
  const figures = useStepFigures(kind);
  const meters = useStepMeters(kind);
  const devices = usePlanningDevices();
  const reasons = usePlanningStepReasons();
  const apex = usePlanningApexAltitude();
  /* The out-of-contact reading takes the contacts as they stand when it is drawn, so their arrival has to draw it again. */
  usePlanningContacts();
  const groups = useMemo(
    () => groupBySource(figures, meters),
    [figures, meters],
  );
  /* The meters and the line saying a step was not reached rest on the step being met; the figures draw whatever the craft did while it was flown. */
  const met = phase?.unmet ? undefined : phase;
  const stretch = met ? { ...met, devices } : undefined;
  const drawn = groups.flatMap((group) => {
    const charts = phase
      ? group.figures.filter((figure) => !figure.row?.only)
      : [];
    const lines = group.meters.flatMap((m) => {
      const text =
        m.valueForStep && step
          ? stretch
            ? m.valueForStep(step, stretch)
            : undefined
          : m.valueFor
            ? met
              ? m.valueFor(met)
              : undefined
            : m.value;
      if (text === undefined) return [];
      const hint =
        m.hintForStep && step && stretch
          ? m.hintForStep(step, stretch)
          : undefined;
      return [{ m, text, hint }];
    });
    /* A group with nothing to draw leaves out its heading too. */
    return charts.length === 0 && lines.length === 0
      ? []
      : [{ source: group.source, charts, lines }];
  });
  return {
    drawn,
    met,
    reason: step ? reasons.get(step.id) : undefined,
    progress: step ? progressToward(step, apex, false) : undefined,
  };
}

/**
 * Whether a step has anything to open to beyond what its badge already says:
 * a reading, a reason it was not reached, or a chart. A chart addressed to the
 * step's kind counts before there is a prediction to draw it over, so the
 * step's control stays put while one is flown. A chart addressed to every step
 * counts only while it has something to draw over this one: `feeds` is the
 * invisible readers that tell, to render beside the step.
 */
export function useStepOpens(
  kind: string,
  step: PlanStep,
  phase: PlanPhase | undefined,
): { opens: boolean; feeds: ReactNode } {
  const { drawn, met, reason, progress } = useStepContents(kind, step, phase);
  const { named, everyStep } = useStepCharts(kind);
  const startUt = usePlanningStartUt();
  const shown = useChartWindow(phase);
  const [drawing, setDrawing] = useState<ReadonlySet<string>>(new Set());
  const onDraws = useCallback((subject: string, draws: boolean) => {
    setDrawing((held) => {
      if (held.has(subject) === draws) return held;
      const next = new Set(held);
      if (draws) next.add(subject);
      else next.delete(subject);
      return next;
    });
  }, []);
  const certain =
    named.length > 0 ||
    drawn.some((group) => group.lines.length > 0) ||
    (!met && (reason !== undefined || progress !== undefined));
  const asked = certain || !shown ? [] : everyStep;
  return {
    opens: certain || asked.some((figure) => drawing.has(figure.subject)),
    feeds: shown
      ? asked.map((figure) => (
          <FigureDraws
            key={figure.subject}
            figure={figure}
            from={shown.from}
            to={shown.to}
            startUt={startUt}
            onDraws={onDraws}
          />
        ))
      : null,
  };
}

/**
 * Everything contributed to a step: core's charts first, then each mod's under
 * its name, with charts of one subject sharing a plot. Each chart is drawn over
 * the step's own stretch of the prediction and a little either side of it,
 * with the step's stretch tinted behind the lines, and each reading is of that
 * stretch. Shown on a step's card when the step is opened.
 */
export function StepDetail({
  kind,
  step,
  phase,
  lead,
}: {
  kind: string;
  step?: PlanStep;
  phase: PlanPhase | undefined;
  /** What the step draws of its own, ahead of the contributions. */
  lead?: ReactNode;
}) {
  const { drawn, met, reason, progress } = useStepContents(kind, step, phase);
  const startUt = usePlanningStartUt();
  const shown = useChartWindow(phase);
  return (
    <Stack gap="related">
      {lead}
      {met ? null : (
        <>
          <Text size="sm" level="muted">
            Not reached in the prediction
          </Text>
          {progress ? (
            <Text size="sm" level="muted">
              {progress}
            </Text>
          ) : null}
          {reason ? (
            <Text size="sm" tone="caution">
              {reason}
            </Text>
          ) : null}
        </>
      )}
      {drawn.map(({ source, charts, lines }) => (
        <HeadedGroup
          key={source ?? "core"}
          heading={
            source ? (
              <Text size="xs" level="muted">
                {source}
              </Text>
            ) : undefined
          }
        >
          {phase
            ? charts.map((figure) => (
                <FigureChart
                  key={figure.subject}
                  figure={figure}
                  from={shown?.from ?? phase.from}
                  to={shown?.to ?? phase.to}
                  startUt={startUt}
                  highlight={phase}
                />
              ))
            : null}
          {lines.length > 0 ? (
            <DataLineGroup>
              {lines.map(({ m, text, hint }) => (
                <DataLine key={m.label} label={m.label} tone={m.tone}>
                  {hint === undefined ? (
                    text
                  ) : (
                    <Tooltip text={hint} announce={false}>
                      <span>
                        {text}
                        <VisuallyHidden data-unit-word="">{`, ${hint}`}</VisuallyHidden>
                      </span>
                    </Tooltip>
                  )}
                </DataLine>
              ))}
            </DataLineGroup>
          ) : null}
        </HeadedGroup>
      ))}
    </Stack>
  );
}

const ROW_TREND = { w: 56, h: 18 } as const;

/** Writes a figure with the decimals asked for, in `unit` where the figure has one. */
export function readoutOf(
  y: readonly number[],
  readout: "first" | "last" | "min" | "max",
  decimals: number,
  unit?: string,
): string | undefined {
  const finite = y.filter(Number.isFinite);
  if (finite.length === 0) return undefined;
  const figure =
    readout === "first"
      ? (finite.find((v) => v > 0) ?? finite[0])
      : readout === "last"
        ? finite[finite.length - 1]
        : readout === "min"
          ? Math.min(...finite)
          : Math.max(...finite);
  return unit
    ? writeQuantity({ magnitude: figure, unit }, { decimals })
    : figure.toFixed(decimals);
}

/**
 * The compact figure a step's contribution asks for at the end of its row: a
 * label, one figure of the step and a small trend. Shown whether or not the
 * step is opened. Draws nothing for a step with no such figure. Until a
 * prediction places the step, the label stands with the null token in the
 * figure's place, so the row keeps its shape.
 */
export function StepRowFigure({
  kind,
  phase,
}: {
  kind: string;
  phase: PlanPhase | undefined;
}) {
  const figures = useStepFigures(kind);
  const startUt = usePlanningStartUt();
  const entry = figures.find((f) => f.row !== undefined);
  const feedFor = entry ?? { series: [] };
  const { data, feeds } = useFigureFeed(
    feedFor,
    phase?.from ?? 0,
    phase?.to ?? 0,
  );
  if (!entry?.row) return null;
  const first = entry.series[0];
  const samples =
    first && phase ? figureSamples(first, data, startUt) : undefined;
  const text = samples
    ? readoutOf(
        samples.y,
        entry.row.readout,
        entry.row.decimals ?? 1,
        entry.unit,
      )
    : undefined;
  return (
    <RowFigure
      label={entry.row.label}
      text={text}
      trend={samples?.y}
      feeds={feeds}
    />
  );
}

/**
 * A label, one figure and a small trend, as a step's row ends in. The null
 * token stands in place of a figure that is absent, and the trend is drawn only
 * where there is more than one point of it. `feeds` is the invisible readers
 * the trend needs.
 */
export function RowFigure({
  label,
  text,
  trend,
  feeds,
}: {
  label: string;
  text: string | undefined;
  trend: readonly number[] | undefined;
  feeds: ReactNode;
}) {
  const points = trend?.filter(Number.isFinite) ?? [];
  return (
    <span
      style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
      data-step-row-figure=""
    >
      {feeds}
      <Text size="xs" level="muted">
        {label}
      </Text>
      <Text size="sm">{text ?? NULL_DISPLAY}</Text>
      {points.length > 1 ? (
        <Sparkline values={points} width={ROW_TREND.w} height={ROW_TREND.h} />
      ) : null}
    </span>
  );
}
