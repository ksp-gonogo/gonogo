import type { ComponentProps } from "@ksp-gonogo/core";
import {
  registerComponent,
  useInSpaceDv,
  useInSpaceStageDv,
  useTelemetry,
  WORKED_DV,
} from "@ksp-gonogo/core";
import { UNAGED_DELTA_V_BUDGET, useProcessor } from "@ksp-gonogo/sitrep-client";
import {
  readingOf,
  stillTrue,
  type TinyEssential,
  type Value,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  EmptyState,
  getWidgetShape,
  Panel,
  ReadoutCaption,
  Section,
} from "@ksp-gonogo/ui-kit";
import type { ReactNode } from "react";
import { magnitudeOf } from "../shared/magnitude";
import { stageToFire } from "../shared/stageToFire";
import {
  DELTA_V_MODE_SHORT,
  type DeltaVMode,
  type FuelStatusConfig,
} from "./config";
import {
  budgetFigure,
  maxStageDeltaV,
  NO_STAGES,
  pickBurnTime,
  pickTotal,
} from "./deltaV";
import { FuelStatusConfigForm } from "./FuelStatusConfigForm";
import read from "./fuel-status.declarations.g";
import { ResourceListSection } from "./ResourceListSection";
import { carries, useResourceRows } from "./resources";
import { StageStackSection } from "./StageStackSection";
import { TotalsSection } from "./TotalsSection";

/** The craft's ΔV in the configured reference, and how long it burns for. */
function useFuelEssentials({
  config,
}: ComponentProps<FuelStatusConfig>): readonly TinyEssential[] {
  const mode: DeltaVMode = config?.deltaVMode ?? "actual";
  const budgetReading = useProcessor(UNAGED_DELTA_V_BUDGET);
  const budget =
    budgetReading?.state === "observed" || budgetReading?.state === "held"
      ? budgetReading.value
      : undefined;
  const dated = <UnitSymbol extends string>(
    figure: Value<UnitSymbol> | null | undefined,
  ) =>
    figure == null || budgetReading === undefined
      ? figure
      : budgetFigure(budgetReading, figure);
  const inSpace = useInSpaceDv();
  const worked = mode === "vac" && budget !== undefined ? inSpace : undefined;
  return [
    {
      label: `ΔV ${DELTA_V_MODE_SHORT[mode]}`,
      value: dated(worked ?? pickTotal(budget, mode)),
      mark: worked ? WORKED_DV : undefined,
      decimals: 0,
    },
    { label: "Burn", value: dated(pickBurnTime(budget, mode)) },
  ];
}

/**
 * The stage the caption names: the one the stage fuel bars are read from, which
 * is the highest listed stage at or below the vessel's counter. Before anything
 * has fired the counter is one above the top stage, so it is not a stage itself.
 * With no stage list, the stage the next press fires.
 */
function captionStage(
  currentStage: number,
  stages: readonly { stage: number }[],
): number {
  const listed = stages.filter((s) => s.stage <= currentStage);
  return listed.length === 0
    ? stageToFire(currentStage)
    : Math.max(...listed.map((s) => s.stage));
}

function FuelStatusComponent({
  config,
  w,
  h,
}: Readonly<ComponentProps<FuelStatusConfig>>) {
  const mode: DeltaVMode = config?.deltaVMode ?? "actual";
  // The staging structure is a fact: staging is an event, so the last reported stage is still the stage.
  const structureReading = useTelemetry("vessel.structure");
  const currentStage = stillTrue(structureReading, undefined)?.currentStage;
  // A count of parts changes by staging, so a held one is drawn marked.
  const partCount = readingOf(
    structureReading,
    (s) => s.partCount ?? undefined,
  );
  /*
   * Every total is the game's own figure off `dv.summary`, never a sum of the stage rows, which are built from a different stage list (see `UNAGED_DELTA_V_BUDGET`).
   * A dated budget is carried and marked held rather than blanked: it only falls by burning and rises by staging or docking, so the last figure is still the figure.
   */
  const budgetReading = useProcessor(UNAGED_DELTA_V_BUDGET);
  const budget =
    budgetReading?.state === "observed" || budgetReading?.state === "held"
      ? budgetReading.value
      : undefined;
  // Gated on the sim having answered: a craft with no engines answers `null` for every total, and the row draws its labelled pair of dashes.
  const budgetReported =
    budget !== undefined &&
    budget.budget.state !== "pending" &&
    // A build whose ΔV sim publishes nothing has not answered and never will, so the row stays away.
    budget.budget.state !== "unowned";
  const dated = <UnitSymbol extends string>(figure: Value<UnitSymbol>) =>
    budgetReading === undefined ? figure : budgetFigure(budgetReading, figure);
  // A vacuum figure is what the craft can do in space, which the game does not state for an engine that will change mode on the way there.
  const inSpace = useInSpaceDv();
  const inSpaceStages = useInSpaceStageDv();
  const inVacuum = mode === "vac" && budget !== undefined;
  const workedTotal = inVacuum ? inSpace : undefined;
  const workedStages = inVacuum ? inSpaceStages : undefined;
  const totalDv =
    magnitudeOf(workedTotal ?? pickTotal(budget, mode)) ?? undefined;
  // `null` when the sim reported no figure, so it still goes through `Unit` rather than the bare-string branch.
  const totalBurnTime = pickBurnTime(budget, mode);

  const dryMass = useTelemetry("vessel.propulsion").dryMass;

  const readings = useResourceRows();

  // Entries arrive high to low (stage 3 first), matching the top-down render order.
  const stages = budget?.stages ?? NO_STAGES;

  // Total ΔV is the headline; resource bars and the stage stack drop bottom-up as height shrinks.
  const cols = w ?? 8;
  const rows = h ?? 14;
  // Wide-short: width compensates for the height gates, so the resource list and stage stack show beneath the totals row.
  const isLandscape = getWidgetShape(w, h).shape === "landscape";
  const showSubtitle = rows >= 5;
  const showResourceList = cols >= 5 && (rows >= 7 || isLandscape);
  const showStageStack = cols >= 5 && (rows >= 10 || isLandscape);

  // Keyed by name so a column keeps its identity as the size gates add and drop them.
  const columns: { key: string; node: ReactNode }[] = [];
  if (showResourceList) {
    columns.push({
      key: "resources",
      node: <ResourceListSection rows={readings} />,
    });
  }
  if (showStageStack && budgetReading !== undefined && stages.length > 0) {
    columns.push({
      key: "stages",
      node: (
        <StageStackSection
          budgetReading={budgetReading}
          stages={stages}
          mode={mode}
          currentStage={currentStage}
          maxStageDv={maxStageDeltaV(stages, mode, workedStages)}
          workedDv={workedStages}
        />
      ),
    });
  }

  // Nothing to put in the body: no stage, no totals, no tank and no stage list. Absent feeds read the same as a craft that carries nothing, so the body says so.
  const hasFigures =
    currentStage !== undefined ||
    budgetReported ||
    stages.length > 0 ||
    readings.some(({ capacity }) => carries(capacity));

  return (
    <Panel
      panelTitle="FUEL · ΔV"
      compactTitle={["FUEL"]}
      sections={[
        !hasFigures && (
          <Section key="empty" full>
            <EmptyState>No fuel data</EmptyState>
          </Section>
        ),
        /* The caption and the totals span the row: they describe the columns rather than sit beside them. */
        showSubtitle && currentStage !== undefined && (
          <Section key="stage" full>
            <ReadoutCaption>
              Stage {captionStage(currentStage, stages)}
            </ReadoutCaption>
          </Section>
        ),
        budgetReported && (
          <Section key="totals" full>
            <TotalsSection
              totalDv={
                totalDv === undefined ? undefined : dated(value("m/s", totalDv))
              }
              totalBurnTime={
                totalBurnTime === null || totalBurnTime === undefined
                  ? totalBurnTime
                  : dated(totalBurnTime)
              }
              dryMass={dryMass}
              partCount={partCount}
              mode={mode}
              totalDvMarking={workedTotal ? WORKED_DV : null}
              compact={rows < 5}
            />
          </Section>
        ),
        ...columns.map(({ key, node }) => <Section key={key}>{node}</Section>),
      ]}
    />
  );
}

registerComponent<FuelStatusConfig>({
  id: "fuel-status",
  name: "Fuel & ΔV",
  description: "Your vessel's fuel, with Δv, burn time and TWR by stage.",
  tags: ["telemetry", "fuel", "delta-v"],
  defaultSize: { w: 8, h: 14 },
  // Four columns by four rows hold the ΔV and the burn time as two label and value rows; the dry mass and part count join from five rows.
  minSize: { w: 4, h: 4 },
  component: FuelStatusComponent,
  tiny: {
    title: "FUEL",
    useEssentials: useFuelEssentials,
  },
  configComponent: FuelStatusConfigForm,
  // The three resource channels rather than per-resource paths: the component reads each map whole, and every `r.resource[X]` alarm target lies inside one of them.
  channels: ["vessel.resources"],
  fields: [
    "vessel.structure.currentStage",
    "vessel.structure.partCount",
    "vessel.parts",
    "vessel.flightModel",
    "vessel.propulsion.dryMass",
    "dv.summary.stageCount",
    "dv.summary.totalDvVac",
    "dv.summary.totalDvAsl",
    "dv.summary.totalDvActual",
    "dv.summary.totalBurnTime",
    "dv.stages",
    "vessel.resources",
    "dv.currentStageResource",
    "dv.currentStageResourceMax",
  ],
  ...read,
  defaultConfig: { deltaVMode: "actual" },
  actions: [],
  augmentSlots: ["fuel-status.sections"],
  pushable: true,
});

export { FuelStatusComponent };
