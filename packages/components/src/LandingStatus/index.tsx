import type { ComponentProps } from "@ksp-gonogo/core";
import {
  registerComponent,
  useGameContext,
  useHeldOpen,
} from "@ksp-gonogo/core";
import { datedFrom, delayVisibility, value } from "@ksp-gonogo/sitrep-sdk";
import {
  Cluster,
  ContainerBreak,
  Countdown,
  type ElementSize,
  NULL_DISPLAY,
  Panel,
  ScrollArea,
  Section,
  Stack,
  Text,
  useElementSize,
} from "@ksp-gonogo/ui-kit";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useMemo,
  useRef,
} from "react";
import {
  DrawnPlots,
  fittedBoardSize,
  plotRowWidth,
  useContributedPlots,
} from "../Plots/PlotBoard";
import { AltitudeRail } from "./AltitudeRail";
import {
  CarriedAltitude,
  predictionOnRail,
  seaLevelOnRail,
} from "./CarriedAltitude";
import { ChangingPlots } from "./ChangingPlots";
import { CommitLayer, REGIME_LABEL, REGIME_TONE } from "./CommitLayer";
import { CrashLine, CrashOutcome } from "./CrashOutcome";
import { CrashReverts } from "./CrashReverts";
import { DescentBoard } from "./DescentBoard";
import {
  ComDatumNote,
  DivertSection,
  HeightSection,
  VelocitySection,
} from "./DescentSections";
import {
  EntryPlots,
  entryWidth,
  PROFILE_SUBJECT,
  SIDE_SUBJECT,
} from "./EntryPlots";
import { EntrySection } from "./EntrySection";
import read from "./landing-status.declarations.g";
import { PlanningLandingStatus } from "./PlanningLanding";
import {
  TerrainReadout,
  TerrainReadoutIdle,
  VerdictBanner,
  VerdictBannerIdle,
} from "./SiteReadouts";
import { SolutionReadouts } from "./SolutionReadouts";
import { ATMOSPHERIC_SITE_GATE_M } from "./siteGate";
import { useEntry } from "./useEntry";
import { useFoldSnap } from "./useFoldSnap";
import { useKeptPlots } from "./useKeptPlots";
import { useLandingModel } from "./useLandingModel";
import { entryOnScreen, useViewChange, useViewOnScreen } from "./useViewChange";
// The widget's own plots, registered into `plots` like any Uplink's; imported here so no module ordering can drop them. They draw in this order, the descent profile last: it is the one that leaves at touchdown, and a plot leaving from the end of the row moves none of the others.
import "./crossSectionPlot";
import "./vesselViewPlot";
import "./touchdownReticlePlot";
import { landedProfile } from "./descentLayers";
import { landedSideView } from "./landedSideView";
import { useLandingEssentials } from "./useLandingEssentials";

export type { FlightReading } from "./CarriedAltitude";

type LandingStatusConfig = Record<string, never>;

/** The order the widget's own plots stand in. The view and the map that projects it sit side by side, so a point is matched across a gutter and not a row. */
const BOARD_ORDER: readonly string[] = [
  "vessel-view",
  "touchdown-site",
  SIDE_SUBJECT,
  PROFILE_SUBJECT,
];

/** The smallest a plot is drawn: below it the touchdown site's heading and compass labels run into each other. */
const MIN_LEGIBLE_PLOT_PX = 200;

/** How much wider than tall the visible window is before the header sits beside the plots rather than above them: a tile this short spends its height on the plots. */
const BESIDE_HEADER_ASPECT = 2.5;

/** The widest the header column grows beside the plots: it takes its content's width up to this, and the plots give up the width the rest of the row needs. */
const HEADER_BESIDE_MAX_PX = 220;

/** The narrowest the readouts column may be beside the plots, for the same reason. */
const READOUTS_MIN_PX = 200;

/**
 * The grid the widget lays out in: the header, the plots under it, then the
 * readouts, with the altitude rail down the side and any height left over
 * below the readouts, or the readouts beside plots `besideReadoutsPx` wide. In
 * a short, wide window the header, the plots and the readouts sit side by
 * side, the plots one row as tall as the window. With no plots the readouts
 * take their room.
 */
function landingLayout(
  rail: boolean,
  plots: { count: number; wide: boolean },
  besideReadoutsPx?: number,
): {
  narrow: CSSProperties;
  wide: CSSProperties;
} {
  const lead = rail ? "rail " : "";
  const spare = besideReadoutsPx === undefined ? "." : ". .";
  const none = plots.count === 0;
  const stackedAreas = [
    "header",
    ...(none ? [] : ["plots"]),
    "readouts",
    spare,
  ];
  const plotsColumn = none
    ? ""
    : ` minmax(0, ${plotRowWidth(plots.count, plots.wide)})`;
  return {
    narrow:
      besideReadoutsPx === undefined
        ? {
            display: "grid",
            gridTemplateColumns: rail
              ? "auto minmax(0, 1fr)"
              : "minmax(0, 1fr)",
            gridTemplateAreas: stackedAreas
              .map((area) => `"${lead}${area}"`)
              .join(" "),
            // The last row is the flexible one, so the rail's window-tall height spans it and the spare height collects under the readouts rather than being shared between the rows above.
            gridTemplateRows: `${none ? "auto auto" : "auto auto auto"} 1fr`,
            alignContent: "start",
            minHeight: "100cqh",
            gap: "var(--gap-section)",
          }
        : {
            display: "grid",
            gridTemplateColumns: `${rail ? "auto " : ""}${besideReadoutsPx}px minmax(0, 1fr)`,
            gridTemplateAreas: ["header header", "plots readouts", spare]
              .map((areas) => `"${lead}${areas}"`)
              .join(" "),
            gridTemplateRows: "auto auto 1fr",
            alignContent: "start",
            minHeight: "100cqh",
            gap: "var(--gap-section)",
          },
    wide: {
      // The plots take up to one row as tall as the window and no more than the width the header and the readouts leave them.
      gridTemplateColumns: `${rail ? "auto " : ""}fit-content(${HEADER_BESIDE_MAX_PX}px)${plotsColumn} minmax(${READOUTS_MIN_PX}px, 1fr)`,
      gridTemplateAreas: `"${lead}header ${none ? "" : "plots "}readouts"`,
      gridTemplateRows: "100cqh",
    },
  };
}

/** The narrowest a column of readouts is when they flow beside the plots. */
const READOUT_COLUMN_PX = 160;

/** The window height below which a stacked header sets its rows side by side, so a short tile spends its height on the plots. */
const COMPACT_HEADER_BELOW_PX = 280;

type Measured = { ref: RefObject<HTMLDivElement>; size: ElementSize };

/** The space between two rows of the layout, and the space kept above and below the plots, both in px. */
interface StackSpacing {
  gap: number;
  inset: number;
}

/**
 * The layout's spacing. Reading it makes the browser lay the page out, so it is
 * read when the window is measured and not on every render.
 */
function useStackSpacing({ ref, size: { w, h } }: Measured): StackSpacing {
  // biome-ignore lint/correctness/useExhaustiveDependencies: another size is what makes the layout take another spacing
  return useMemo(() => {
    const layout = ref.current?.firstElementChild;
    if (!layout) return { gap: 0, inset: 0 };
    const style = getComputedStyle(layout);
    return {
      gap: Number.parseFloat(style.rowGap) || 0,
      inset:
        Number.parseFloat(
          style.getPropertyValue("--inset-contributed-plots"),
        ) || 0,
    };
  }, [ref, w, h]);
}

/**
 * Where the plots go in a window that stacks them under the header: the
 * height they have, so a regular tile shows them whole before the readouts,
 * and the width they take when that leaves the readouts room beside them. None
 * in a wide window, where the plots sit beside the header, or before the window
 * has been measured.
 */
function stackedPlots(
  { w, h }: ElementSize,
  header: ElementSize,
  { gap, inset }: StackSpacing,
  widthIn: (width: number, room: number) => number,
): { room: number; besideReadoutsPx?: number } | undefined {
  if (w === 0 || header.h === 0) return undefined;
  if (w / h >= BESIDE_HEADER_ASPECT) return undefined;
  const room = h - header.h - gap - 2 * inset;
  const board = widthIn(header.w, room);
  return header.w - board - gap >= READOUTS_MIN_PX
    ? { room, besideReadoutsPx: board }
    : { room };
}

function LandingStatusComponent(
  props: Readonly<ComponentProps<LandingStatusConfig>>,
) {
  return useGameContext().mode === "planning" ? (
    <PlanningLandingStatus />
  ) : (
    <LiveLandingStatus {...props} />
  );
}

function LiveLandingStatus({
  w,
}: Readonly<ComponentProps<LandingStatusConfig>>) {
  const model = useLandingModel();
  const onScreen = useViewOnScreen();
  const wanted = useEntry(model, entryOnScreen(onScreen[0]));
  const windowBox = useElementSize({ w: 0, h: 0 });
  const headerBox = useElementSize({ w: 0, h: 0 });
  const spacing = useStackSpacing(windowBox);
  const readoutsStack = useRef<HTMLDivElement>(null);
  const {
    flight,
    flightReading,
    landing,
    solution,
    landed,
    splashed,
    noLandingVector,
    contactLoss,
    board,
    clocks,
    linkUnheard,
    live,
    mayInstruct,
    bodyName,
    atmospheric,
    inAtmosphere,
    heightFromTerrain,
    usingComDatum,
    aglReading,
    crash,
  } = model;

  const width = w ?? 8;
  // Instruments and the altitude rail come in together at a comfortable width; below it, plain readouts.
  const showScope = width >= 6;
  // Below this width a plot is narrower than legible; each plot still decides for itself whether it exists.
  const showPlots = width >= 8;
  // The crash that ended the flight, shown after the game has left the flight scene: a record of the last flight, with nothing live beside it.
  const heldOpen = useHeldOpen();
  const recordOnly = crash !== undefined && heldOpen === "crash-ending";
  // Whether the craft is on its way down to the ground, which the burn figures rest on.
  const descending = !recordOnly && !(board === "not-descending" && !landed);
  // The readouts stand up front whenever a vessel is reporting: the widget exists to make a landing prediction, so they are there before one exists. Only a flight with nothing reporting gives way to the notice.
  const showBoard = !recordOnly && (descending || flight !== undefined);

  const kept = useKeptPlots(useContributedPlots(), model, BOARD_ORDER);
  // A crash ends the descent and takes the vessel's readings with it: the plots stay, holding what they last drew.
  const plotsAllowed = showBoard || (crash !== undefined && showPlots);
  const inEntry = wanted.view === "entry";
  const { standing, change, reached, finish } = useViewChange(
    onScreen,
    {
      view: plotsAllowed ? wanted.view : "site",
      // Another author's plots stand through the entry as they do through the rest of the descent.
      plots: plotsAllowed
        ? kept.plots
            .map((plot) => plot.subject)
            .filter((subject) => !inEntry || !BOARD_ORDER.includes(subject))
        : [],
      flight: kept.flight,
    },
    windowBox.ref,
    readoutsStack,
    showPlots &&
      (onScreen[0].drawn?.view !== "entry" || wanted.entry !== undefined),
  );
  const { view } = standing;
  const entry = view === "entry" ? wanted.entry : undefined;
  // What only this widget knows of a craft that is down is drawn on its last pictures here: the speed it touched down at, and where it stands. A crash keeps the side view where contact ended.
  const pictures = new Map(
    [...kept.pictures].map(([subject, plot]) => {
      if (!landed) return [subject, plot];
      if (subject === PROFILE_SUBJECT)
        return [
          subject,
          {
            ...plot,
            layers: landedProfile(plot.layers, model.touchdownSpeed),
          },
        ];
      if (subject === SIDE_SUBJECT && crash === undefined)
        return [
          subject,
          {
            ...plot,
            layers: landedSideView(plot, kept.craftFrom.get(subject), splashed),
          },
        ];
      return [subject, plot];
    }),
  );
  const plots = standing.plots.flatMap(
    (subject) => pictures.get(subject) ?? [],
  );
  const plotsShown = plots.length > 0 || (entry !== undefined && showPlots);
  // The altitude rail is a gauge, so it is chrome rather than a contributed plot.
  const showRail = showScope;
  // An atmospheric site is described under the same altitude gate its terrain plots draw under; on a vacuum board a sample is enough.
  const atmosphericPlotsShown =
    atmospheric &&
    view === "site" &&
    landing?.sampleSource != null &&
    heightFromTerrain?.lessThan(ATMOSPHERIC_SITE_GATE_M) === true;
  // Whether the site text beside the plots (verdict banner, biome and terrain line) has a site to describe.
  const siteReadoutsShown =
    showPlots &&
    landing?.sampleSource != null &&
    (!atmospheric || atmosphericPlotsShown);
  // The velocity vector is meaningful only for a solved descent at width; once landed the scope stays as a touchdown view.
  const scopeShown =
    (board === "vacuum-solved" || landed || atmosphericPlotsShown) && showScope;

  // With delay switched off there is no round trip to state; out of contact the row stays, with a dash.
  const roundTripShown =
    clocks.roundTripSeconds == null ||
    delayVisibility(clocks.roundTripSeconds / 2) === "shown";

  // With the board up the descent already keeps a row for the body, so the crash takes that row's place and nothing above the plots grows.
  const crashInContext =
    crash !== undefined && showBoard && bodyName !== undefined;
  const bodyLine = `${bodyName} · ${inAtmosphere ? "atmospheric" : "vacuum"}`;
  const stacked = plotsShown
    ? stackedPlots(windowBox.size, headerBox.size, spacing, (width, room) =>
        entry
          ? Math.ceil(Math.min(width, entryWidth(room)))
          : fittedBoardSize(
              plots.length,
              width,
              room,
              plots.some((plot) => plot.held !== undefined),
              standing.plots.includes(SIDE_SUBJECT),
            ).width,
      )
    : undefined;
  // Beside the plots the readouts flow into columns instead of one tall stack, so a short, wide tile shows them whole: each block stays in one column, the velocity and the board come first and the burn figures run across all the columns under them. In the stack the burn figures follow the velocity.
  const readoutsBeside =
    windowBox.size.h > 0 &&
    windowBox.size.w / windowBox.size.h >= BESIDE_HEADER_ASPECT;
  const compactHeader =
    windowBox.size.h > 0 &&
    windowBox.size.w / windowBox.size.h < BESIDE_HEADER_ASPECT &&
    windowBox.size.h < COMPACT_HEADER_BELOW_PX;
  const heldGrade =
    flightReading.state === "held" ? flightReading.grade : undefined;
  const plotEls = (
    <>
      {entry && showPlots && (
        <EntryPlots
          drawing={entry.drawing}
          fitHeight={stacked?.room}
          fill={readoutsBeside}
          rows={
            readoutsBeside || stacked?.besideReadoutsPx !== undefined
              ? undefined
              : entry.rows
          }
          held={heldGrade}
        />
      )}
      {/* The plots arrive already built, so drawing them fetches no Topic */}
      {/* gonogo:reads none */}
      <DrawnPlots
        plots={plots}
        minPlotPx={MIN_LEGIBLE_PLOT_PX}
        fitHeight={entry ? undefined : stacked?.room}
        wide={SIDE_SUBJECT}
      />
    </>
  );

  const comDatumNote = <ComDatumNote model={model} />;
  const burnReadouts = (
    <SolutionReadouts model={model} showTrend={scopeShown} />
  );
  const entryEl = entry && <EntrySection entry={entry} />;
  // Everything the board says is of the way down.
  const boardEl = landed ? null : <DescentBoard model={model} />;
  const velocityEl = <VelocitySection model={model} />;

  // ASL on any frame a payload has arrived; its interval appears once the link stops being current.
  const carriedAltitudeEl = flight ? (
    <CarriedAltitude reading={flightReading} landed={landed} />
  ) : null;

  const heightEl = showRail ? null : <HeightSection model={model} />;
  const divertEl = <DivertSection model={model} />;

  const commitLayerEl = (
    <CommitLayer
      keepsRoom={plotsShown}
      inline={compactHeader}
      regime={clocks.regime}
      live={live}
      mayInstruct={mayInstruct}
      centreOfMass={usingComDatum}
      suicideBurnCountdown={solution.suicideBurnCountdown}
      commitInSeconds={clocks.commitInSeconds}
      committed={clocks.committed}
      landed={landed}
      splashed={splashed}
      onPad={model.onPad}
      descending={descending}
      predicted={landing !== undefined}
      orbitImpactSeconds={model.orbitImpactSeconds}
      sinceImpactSeconds={model.sinceImpactSeconds}
      burnSolve={!atmospheric}
      crashed={crash !== undefined}
      contactLoss={contactLoss}
      noLandingVector={noLandingVector}
      impactSpeed={solution.bestSpeedAtImpact}
      burning={model.burning}
      engine={model.engine}
      parachute={{
        deployment: landing?.parachuteDeployment ?? null,
        safety: landing?.parachuteDeploySafety ?? null,
        fullDeployAltitude: landing?.parachuteFullDeployAltitude ?? null,
      }}
    />
  );

  // Both rows are in the layout whenever the plots are, empty until there is a site, so a site arriving moves nothing below them.
  // DIVERT tells a descent to go somewhere else, which a craft that is down cannot do. One that landed whole past the figures keeps no verdict.
  const verdictShown =
    siteReadoutsShown && !(landed && model.hazardVerdict.verdict === "DIVERT");
  // A craft that is down has no site still to be found.
  const noVerdictToCome =
    landed && (!verdictShown || model.hazardVerdict.verdict === null);
  const verdictBannerEl =
    !showPlots || noVerdictToCome ? null : verdictShown ? (
      <VerdictBanner model={model} />
    ) : (
      <VerdictBannerIdle />
    );
  const terrainReadoutEl = !showPlots ? null : siteReadoutsShown ? (
    <TerrainReadout model={model} />
  ) : (
    <TerrainReadoutIdle />
  );

  const railShown = showRail && showBoard;
  const readoutEls = (wrapped: boolean) => {
    const block = (node: ReactNode, span = false) =>
      wrapped ? <ReadoutBlock span={span}>{node}</ReadoutBlock> : node;
    const burn = block(burnReadouts, true);
    return (
      <>
        {block(verdictBannerEl)}
        {block(terrainReadoutEl)}
        {readoutsBeside ? (
          <>
            {block(velocityEl)}
            {entryEl && block(entryEl)}
            {block(boardEl)}
          </>
        ) : (
          <>
            {entryEl && block(entryEl)}
            {block(boardEl)}
            {block(velocityEl)}
            {burn}
          </>
        )}
        {block(carriedAltitudeEl)}
        {block(comDatumNote)}
        {block(heightEl)}
        {block(divertEl)}
        {readoutsBeside && burn}
      </>
    );
  };
  // Stacked under the plots, the readouts scroll with the window, and the glow at its foot must not dim one at rest.
  useFoldSnap(
    readoutsStack,
    windowBox.ref,
    showPlots && windowBox.size.w / windowBox.size.h < BESIDE_HEADER_ASPECT,
  );
  const layout = landingLayout(
    railShown,
    // Two plots one above the other take one square's width.
    entry
      ? { count: 1 + plots.length, wide: false }
      : { count: plots.length, wide: standing.plots.includes(SIDE_SUBJECT) },
    showPlots ? stacked?.besideReadoutsPx : undefined,
  );

  return (
    <Panel
      panelTitle="LANDING"
      // The link regime is the widget's state, so it sits in the header with the other state badges rather than in the body, where its width would move the rows.
      // A live link is the ordinary state and says nothing; only a staged, autonomous or missing one does. A link nothing has been heard of yet is not a missing one, and a crash leaves no descent for a link to carry.
      panelBadges={
        crash !== undefined ||
        clocks.regime === "live" ||
        (clocks.regime === "no-path" && linkUnheard)
          ? []
          : [
              {
                id: "landing-regime",
                label: REGIME_LABEL[clocks.regime],
                tone: REGIME_TONE[clocks.regime],
                title:
                  "How the vessel's link to the ground is carrying this descent",
              },
            ]
      }
      // No vessel reporting and no crash on record: the panel has nothing to present, so it gives its body over to the reason.
      inactive={!showBoard && !crash ? "No landing in progress" : undefined}
      // Host-derived: the panel watches every topic this widget declares.
      sections={
        <Section
          key="landing"
          fill
          // Out over the body's bottom inset, so this scroller's glow ends on the panel's edge like the body's own.
          style={{ marginBottom: "calc(-1 * var(--panel-body-bottom))" }}
        >
          <ScrollArea>
            {/* The visible window: sized in both axes, so the layout reads its height in container units, and positioned, so nothing absolutely placed inside escapes the scroller. Its bottom padding keeps the inset the body would have given the content. */}
            <div
              ref={windowBox.ref}
              style={{
                containerType: "size",
                height: "100%",
                position: "relative",
                paddingBottom: "var(--panel-body-bottom)",
              }}
            >
              <ContainerBreak
                atAspect={BESIDE_HEADER_ASPECT}
                narrow={layout.narrow}
                wide={layout.wide}
              >
                {railShown && (
                  // Sticky and as tall as the visible window, so the whole scale and its cue stay in view while the readouts scroll.
                  <div
                    style={{
                      gridArea: "rail",
                      position: "sticky",
                      top: 0,
                      alignSelf: "start",
                      height: "100cqh",
                      // An instrument dimension: the width the scale's labels and track need.
                      width: 64,
                    }}
                  >
                    <AltitudeRail
                      agl={aglReading}
                      prediction={
                        landed
                          ? null
                          : predictionOnRail(flightReading, aglReading)
                      }
                      seaLevel={seaLevelOnRail(flightReading, aglReading)}
                      verticalSpeed={solution.verticalSpeed}
                      centreOfMass={usingComDatum}
                      landed={landed}
                      ignitionAltitude={
                        landed || !model.mayInstruct
                          ? null
                          : solution.ignitionAltitude
                      }
                      suicideBurnCountdown={
                        landed || !model.mayInstruct
                          ? null
                          : solution.suicideBurnCountdown
                      }
                      instructionWithheld={!model.mayInstruct}
                      burning={model.burning}
                      live={clocks.regime === "live"}
                    />
                  </div>
                )}
                {/* The link state first: a delayed descent is flown by these countdowns, so a narrow tile must not fold them away. Through a descent every row is always present, so no state can change the height above the plots. */}
                <div
                  ref={headerBox.ref}
                  style={{ gridArea: "header", minWidth: 0 }}
                >
                  <HeaderRows compact={compactHeader}>
                    <HeaderRows compact={compactHeader} inner>
                      {commitLayerEl}
                      {crash && !crashInContext && (
                        <CrashOutcome crash={crash} record={recordOnly} />
                      )}
                      {crash && !recordOnly && !crashInContext && (
                        <CrashReverts />
                      )}
                      {showBoard && roundTripShown && (
                        <Text level="muted">
                          RT{" "}
                          {clocks.roundTripSeconds != null ? (
                            <Countdown
                              value={datedFrom(
                                model.delayCurrency,
                                value("s", clocks.roundTripSeconds),
                              )}
                              precise
                            />
                          ) : (
                            NULL_DISPLAY
                          )}
                        </Text>
                      )}
                    </HeaderRows>
                    {bodyName !== undefined &&
                      !recordOnly &&
                      (crashInContext ? (
                        <CrashLine crash={crash} context={bodyLine} />
                      ) : (
                        <Text level="muted" size="xs">
                          {bodyLine}
                        </Text>
                      ))}
                  </HeaderRows>
                </div>
                {plotsShown && (
                  // Beside the header the plots are one row as tall as the window, and the readouts take the rest of the width.
                  <ContainerBreak
                    atAspect={BESIDE_HEADER_ASPECT}
                    narrow={{
                      gridArea: "plots",
                      minWidth: 0,
                      display: "flex",
                      flexDirection: "column",
                      // No FramedDisplay: a contributed plot's chart owns its frame.
                      padding: showPlots
                        ? "var(--inset-contributed-plots)"
                        : undefined,
                    }}
                    wide={
                      {
                        padding: 0,
                        "--grid-squares-height": "100cqh",
                      } as CSSProperties
                    }
                  >
                    {plotEls}
                  </ContainerBreak>
                )}
                {showBoard && (
                  // Beside the plots the readouts scroll on their own, so the window never scrolls the plots out of view.
                  <ContainerBreak
                    atAspect={BESIDE_HEADER_ASPECT}
                    narrow={
                      {
                        gridArea: "readouts",
                        minWidth: 0,
                        "--bleed-inline": "0px",
                      } as CSSProperties
                    }
                    wide={{
                      display: "flex",
                      flexDirection: "column",
                      // Down over the window's bottom inset, so this scroller's glow ends on the panel's edge.
                      height: "calc(100cqh + var(--panel-body-bottom))",
                    }}
                  >
                    <ScrollArea>
                      {/* Positioned, so nothing absolutely placed in the readouts escapes this scroller. */}
                      <div style={{ position: "relative" }}>
                        {crashInContext && !recordOnly && <CrashReverts />}
                        {showPlots ? (
                          <div ref={readoutsStack}>
                            <ContainerBreak
                              atAspect={BESIDE_HEADER_ASPECT}
                              narrow={{
                                display: "flex",
                                flexDirection: "column",
                                gap: "var(--gap-section)",
                              }}
                              // The window's bottom inset, which this scroller reaches down over.
                              wide={
                                {
                                  display: "block",
                                  columnWidth: READOUT_COLUMN_PX,
                                  columnGap: "var(--gap-section)",
                                  "--readout-block": "block",
                                  "--readout-span": "all",
                                  "--readout-pad": "var(--gap-related)",
                                  paddingBottom: "var(--panel-body-bottom)",
                                  // The last block's trailing space is not content, so it must not make a column that fits scroll.
                                  marginBottom: "calc(-1 * var(--gap-related))",
                                } as CSSProperties
                              }
                            >
                              {readoutEls(true)}
                            </ContainerBreak>
                          </div>
                        ) : (
                          <Stack>{readoutEls(false)}</Stack>
                        )}
                      </div>
                    </ScrollArea>
                  </ContainerBreak>
                )}
              </ContainerBreak>
              {change && (
                <ChangingPlots
                  key={change.id}
                  change={change}
                  drawing={wanted.entry?.drawing}
                  held={heldGrade}
                  pictures={pictures}
                  window={windowBox.ref}
                  stack={readoutsStack}
                  reached={reached}
                  onEnd={finish}
                />
              )}
            </div>
          </ScrollArea>
        </Section>
      }
    />
  );
}

/**
 * One readout in the stack. Beside the plots (the wide layout sets the
 * variables) it is a block that stays whole in its column, and with `span` it
 * runs across every column; in the narrow stack it adds no box of its own.
 */
function ReadoutBlock({
  span,
  children,
}: Readonly<{ span: boolean; children: ReactNode }>) {
  return (
    <div
      style={{
        display: "var(--readout-block, contents)",
        breakInside: "avoid",
        // A margin, so the empty blocks of a state with nothing to say collapse into one gap instead of each adding their own.
        marginBottom: "var(--readout-pad, 0)",
        marginTop: span ? "var(--readout-pad, 0)" : undefined,
        columnSpan: span ? ("var(--readout-span, none)" as "all") : undefined,
      }}
    >
      {children}
    </div>
  );
}

/**
 * The header's rows: stacked, or in a short tile side by side and wrapping,
 * so the header gives its height to the plots.
 */
function HeaderRows({
  compact,
  inner = false,
  children,
}: {
  compact: boolean;
  inner?: boolean;
  children: ReactNode;
}) {
  // One wrapping row for every item, so a short line joins the one before it.
  if (compact)
    return inner ? (
      children
    ) : (
      <Cluster justify="start" align="baseline" gap="related" wrap>
        {children}
      </Cluster>
    );
  return inner ? (
    <Stack>{children}</Stack>
  ) : (
    <Stack gap="section-compact">{children}</Stack>
  );
}

registerComponent<LandingStatusConfig>({
  id: "landing-status",
  name: "Landing Status",
  description:
    "Altitude, time to impact and suicide burn for a powered landing.",
  tags: ["telemetry", "landing"],
  // Wide enough for the plots to sit side by side, and tall enough for every row of the worst state (a crash) to be in view without scrolling.
  defaultSize: { w: 14, h: 24 },
  minSize: { w: 4, h: 6 },
  component: LandingStatusComponent,
  tiny: {
    title: "LANDING",
    useEssentials: useLandingEssentials,
  },
  channels: ["vessel.flight", "vessel.landing"],
  dataRates: { fast: ["vessel.flight", "vessel.landing"] },
  ...read,
  // The scene, career and mode reads only choose what it draws; a landing is a pilot's instrument.
  seats: ["mission-control", "pilot"],
  defaultConfig: {},
  augmentSlots: ["landing-status.sections", "landing-status.actions"],
  // Declaring the slot is the whole opt-in; the widget's own descent profile arrives through it too.
  contributionSlots: ["plots"],
  pushable: true,
  // The crash that ended a flight is a record the widget keeps showing after the game leaves the flight scene.
  heldOpenBy: ["crash-ending"],
});

export { LandingStatusComponent };
