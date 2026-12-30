import type { ComponentProps } from "@ksp-gonogo/core";
import {
  defineTopicManifest,
  registerComponent,
  type TransferSolution,
  useActionInput,
  useInSpaceDv,
} from "@ksp-gonogo/core";
import {
  bodyAtIndex,
  CELESTIAL_FACTS,
  type CelestialBody,
  UNAGED_DELTA_V_BUDGET,
  useProcessor,
  useSystemInstant,
  useViewUt,
} from "@ksp-gonogo/sitrep-client";
import { stillTrue, TargetKind, value } from "@ksp-gonogo/sitrep-sdk";
import { Placeholder } from "@ksp-gonogo/ui";
import {
  Badge,
  Cluster,
  derivedMarking,
  ephemerisFigureOf,
  FieldLabel,
  Input,
  kspCalendar,
  Panel,
  Section,
  Select,
  Unit,
} from "@ksp-gonogo/ui-kit";
import { useEffect, useMemo, useState } from "react";
import { useAlarmCreator } from "../shared/AlarmsLauncher";
import type { HeldSince } from "../shared/heldFigure";
import { magnitudeOf, magnitudeOr } from "../shared/magnitude";
import {
  type TimeTrigger,
  type TransferWindowActions,
  type TransferWindowConfig,
  transferWindowActions,
} from "./config";
import { bodyLabel, STATUS_LABEL, STATUS_SEVERITY } from "./labels";
import { PhaseDial } from "./PhaseDial";
import { Porkchop, PorkchopUnknown } from "./Porkchop";
import { type BudgetGap, ReachList } from "./ReachList";
import {
  Body,
  ContentGrid,
  LeftCol,
  ListTitle,
  Muted,
  NowFacts,
  NowLabel,
  NowRow,
  NowValue,
  RouteSelect,
} from "./styles";
import read from "./transfer-window.declarations.g";
import {
  cheapestFirst,
  computeTransfer,
  lowParkingAltitude,
  nextGridWindow,
  porkchopGridQuantum,
  quantiseGridUt,
  reachEntries,
  reachFromPorkchops,
  transferDestinations,
  upcomingWindows,
  windowEntry,
  windowStatus,
} from "./transferData";
import { useNextWindowGrids } from "./useNextWindowGrids";
import { type PorkchopResult, usePorkchops } from "./usePorkchop";
import { WindowsList } from "./WindowsList";

export type { TransferWindowActions } from "./config";

const topics = defineTopicManifest({
  channels: ["trackingStation.bodies"],
  optionalChannels: [
    "vessel.orbit",
    "target.available",
    "dv.summary",
    "vessel.parts",
    "vessel.flightModel",
    "vessel.structure",
    ...read.optionalChannels,
  ],
});

/** Stable empty catalogue: `useProcessor` answers undefined before the first frame. */
const NO_BODIES: CelestialBody[] = [];

const WINDOW_COUNT = 5;

/** How long a route stays chosen before its later windows are solved, so stepping through destinations builds one grid each. */
const LATER_WINDOWS_DELAY_MS = 300;

/** `value`, once it has stayed the same for `delayMs`. */
function useSettled(value: string, delayMs: number): string | null {
  const [settled, setSettled] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/**
 * Transfer Window: departure planning derived client-side from the body
 * elements on `trackingStation.bodies`. Three linked instruments: the phase dial, the
 * windows list (select a row to focus the chart on it), and the porkchop Δv
 * surface for the selected window.
 */
function TransferWindowComponent({
  config,
}: ComponentProps<TransferWindowConfig>) {
  const showPorkchop = config?.showPorkchop ?? true;
  const leadSeconds = (config?.leadHours ?? 6) * 3600;
  const reserveDeltaV = config?.reserveDeltaV ?? 0;

  // Only events move the parking orbit, so a held one still describes it; only its Δv figures rest on it, and they draw held.
  const orbitReading = topics.useTelemetry("vessel.orbit");
  // The observation overlaid with what the conic moved; a `ReckonableReading` cannot go through `stillTrue`.
  const observedOrbit =
    orbitReading.state === "observed" || orbitReading.state === "held"
      ? orbitReading.value
      : undefined;
  const orbit =
    observedOrbit !== undefined && orbitReading.reckoning.status === "available"
      ? { ...observedOrbit, ...orbitReading.reckoning.value }
      : observedOrbit;
  // Held or modelled, the parking orbit's mark goes on every figure the orbit sets (the ejection and reach figures).
  const orbitMarking = derivedMarking(orbitReading);
  const orbitConfirmedAbsent = orbitReading.state === "absent";
  // A catalogue only changes when the game does, so a held one is still the catalogue.
  const factsReading = useProcessor(CELESTIAL_FACTS);
  const facts =
    factsReading?.state === "observed" || factsReading?.state === "held"
      ? factsReading.value
      : undefined;
  const bodies = facts?.bodies ?? NO_BODIES;
  const poses = useSystemInstant();
  // Through the canonical funnel, which coalesces a non-finite reading to 0 rather than passing NaN into the porkchop.
  const nowUt = magnitudeOr(useViewUt(), 0);

  /**
   * The vehicle's Δv budget: a description, so a held one is still drawn, never
   * withheld. An old budget can only OVER-state reach (it falls by burning), so
   * `budgetHeld` hollows the verdict pips: a held `GO` must not read as `GO`.
   */
  const budgetReading = useProcessor(UNAGED_DELTA_V_BUDGET);
  const budget =
    budgetReading?.state === "observed" || budgetReading?.state === "held"
      ? budgetReading.value
      : undefined;
  const inSpace = useInSpaceDv();
  /* The game gives 0 vacuum Δv for an engine breathing air, so its mode in space is counted instead */
  const budgetWorked = budget !== undefined && inSpace !== undefined;
  const budgetDeltaV = magnitudeOf(budgetWorked ? inSpace : budget?.totalVac);
  const budgetHeld = budget?.budget.state === "held";
  const budgetHeldSince: HeldSince = budgetHeld
    ? { asOfUt: budget?.budget.asOfUt }
    : null;
  /* A figure, or why there is none: told apart because each reads differently to the operator. A summary that arrived with no usable total is not the same as one that never came. */
  const budgetGap: BudgetGap | null =
    budgetDeltaV != null
      ? null
      : budget?.budget.confirmedAbsent
        ? "absent"
        : budget === undefined || budget.budget.state === "pending"
          ? "pending"
          : "unusable";
  const createAlarm = useAlarmCreator<TimeTrigger>();

  // With no active vessel there is no orbit to depart from, so the operator picks the origin body and a circular parking altitude instead.
  const noFlight = orbit === undefined && orbitConfirmedAbsent;
  const [pickedOriginIndex, setPickedOriginIndex] = useState<number | null>(
    null,
  );
  const [altitudeKmText, setAltitudeKmText] = useState<string | null>(null);
  const wireBodies = topics.useTelemetry("trackingStation.bodies");
  const homeIndex =
    wireBodies.state === "observed" || wireBodies.state === "held"
      ? wireBodies.value.bodies.find((b) => b.isHome === true)?.index
      : undefined;
  const originChoices = useMemo(
    () =>
      bodies.filter(
        (b) =>
          b.radius != null &&
          Number.isFinite(b.radius) &&
          transferDestinations(b, bodies).length > 0,
      ),
    [bodies],
  );
  const chosenOrigin = noFlight
    ? (originChoices.find((b) => b.index === pickedOriginIndex) ??
      originChoices.find((b) => b.index === homeIndex) ??
      originChoices[0])
    : undefined;
  const defaultAltitudeKm = chosenOrigin
    ? Math.round(lowParkingAltitude(chosenOrigin) / 1000)
    : 0;
  const typedAltitudeKm =
    altitudeKmText === null ? Number.NaN : Number(altitudeKmText);
  const altitudeKm =
    altitudeKmText !== null &&
    altitudeKmText.trim() !== "" &&
    Number.isFinite(typedAltitudeKm) &&
    typedAltitudeKm >= 0
      ? typedAltitudeKm
      : defaultAltitudeKm;

  const origin = noFlight
    ? chosenOrigin
    : bodyAtIndex(facts, orbit?.referenceBodyIndex);

  const dests = useMemo(
    () => (origin ? transferDestinations(origin, bodies) : []),
    [origin, bodies],
  );

  /**
   * Seeds the destination: an explicit pick wins, then the targeted body, then
   * the first sibling. The roster is a fact, so a held list still seeds it, and
   * a confirmed empty roster means nothing is targeted like a missing one does.
   */
  const targetList = stillTrue(
    topics.useTelemetry("target.available"),
    undefined,
  );
  const targetBodyIndex = useMemo(
    () =>
      targetList?.entries.find((e) => e.isCurrent && e.kind === TargetKind.Body)
        ?.bodyIndex ?? null,
    [targetList],
  );

  const [destIndex, setDestIndex] = useState<number | null>(null);
  const dest = useMemo(
    () =>
      dests.find((d) => d.index === destIndex) ??
      (targetBodyIndex != null
        ? dests.find((d) => d.index === targetBodyIndex)
        : undefined) ??
      dests[0] ??
      null,
    [dests, destIndex, targetBodyIndex],
  );
  // The phase angles and window figures are functions of the two bodies' orbits and the clock, nothing else.
  const ephemerisFigure = useMemo(
    () => ephemerisFigureOf(poses, [origin, dest]),
    [poses, origin, dest],
  );

  const cycleDestination = () => {
    if (dests.length === 0) return;
    const cur = dests.findIndex((d) => d.index === (dest?.index ?? -1));
    const next = dests[(cur + 1) % dests.length];
    if (next) setDestIndex(next.index);
  };

  useActionInput<TransferWindowActions>({
    "cycle-destination": (payload) => {
      if (payload.kind === "button" && payload.value !== true) return undefined;
      cycleDestination();
      return undefined;
    },
  });

  // Periapsis radius, `a(1 - e)`, kept in the algebra.
  const flightParkingRadius =
    orbit?.sma != null && orbit?.ecc != null
      ? orbit.sma.times(value("1", 1).minus(orbit.ecc)).magnitude
      : null;
  const parkingRadius = noFlight
    ? chosenOrigin?.radius != null
      ? chosenOrigin.radius + altitudeKm * 1000
      : null
    : flightParkingRadius;

  const solution: TransferSolution | null = useMemo(
    () =>
      origin && dest && parkingRadius != null && Number.isFinite(parkingRadius)
        ? computeTransfer({ origin, dest, bodies, poses, parkingRadius, nowUt })
        : null,
    [origin, dest, bodies, poses, parkingRadius, nowUt],
  );

  /**
   * The porkchop's inputs are rounded before they reach a memo: a grid is 1,024
   * Lambert solves and `useViewUt` notifies every frame. The quantum scales with
   * the Hohmann transfer time the axes are drawn in, so it holds at any warp.
   */
  const gridQuantum = solution
    ? porkchopGridQuantum(solution.transferTimeSec)
    : null;
  const quantise = (ut: number): number => quantiseGridUt(ut, gridQuantum);

  // Every destination's next window, for the reach table and the list alike.
  const solutions =
    origin && parkingRadius != null && Number.isFinite(parkingRadius)
      ? dests.flatMap((d) => {
          const found = computeTransfer({
            origin,
            dest: d,
            bodies,
            poses,
            parkingRadius,
            nowUt,
          });
          return found ? [{ dest: d, solution: found }] : [];
        })
      : [];
  const nextGrids = useNextWindowGrids({
    origin,
    bodies,
    selectedIndex: dest?.index ?? null,
    wanted: solutions.map((s) => ({
      dest: s.dest,
      window: nextGridWindow(s.solution, nowUt),
    })),
  });
  const baseResult: PorkchopResult = (dest &&
    nextGrids.results.get(dest.index)) ?? {
    grid: null,
    status: solution ? "pending" : "idle",
  };
  // Later windows lie wholly in the future, so their grids hold still until the windows themselves move.
  const synodic = solution?.synodicPeriodSec;
  const route = `${origin?.index}:${dest?.index}`;
  // A game that has not answered for the next window is not asked for four more.
  const [answeredRoute, setAnsweredRoute] = useState<string | null>(null);
  useEffect(() => {
    if (baseResult.status === "ready") setAnsweredRoute(route);
  }, [baseResult.status, route]);
  const settled =
    useSettled(route, LATER_WINDOWS_DELAY_MS) === route &&
    answeredRoute === route;
  const laterResults = usePorkchops({
    origin,
    dest,
    bodies,
    windows:
      settled && solution && synodic !== undefined && Number.isFinite(synodic)
        ? Array.from({ length: WINDOW_COUNT - 1 }, (_, k) => ({
            nowUt: 0,
            centerDepUt: quantise(solution.departureUt + (k + 1) * synodic),
          }))
        : [],
  });
  const results = [baseResult, ...laterResults];

  const grids = results.map((r) => r.grid);
  // A porkchop the game has not answered for is not a porkchop that is absent: its figures wait rather than fall back to the coplanar model.
  const gameRefused = baseResult.status === "refused";
  const answered = (r: PorkchopResult | undefined) =>
    r === undefined ? gameRefused : r.status !== "pending";
  const departure =
    origin?.gravParameter != null && parkingRadius != null
      ? { muOrigin: origin.gravParameter, parkingRadius }
      : null;
  const windows =
    solution && departure
      ? upcomingWindows(solution, grids, departure, nowUt, WINDOW_COUNT).map(
          (w) => (answered(results[w.index]) ? w : { ...w, awaiting: true }),
        )
      : [];
  const nextWindows = new Map(
    departure
      ? solutions
          .filter((s) => answered(nextGrids.results.get(s.dest.index)))
          .map((s) => [
            s.dest.index,
            windowEntry(
              0,
              nextGrids.results.get(s.dest.index)?.grid,
              s.solution,
              departure,
              nowUt,
            ),
          ])
      : [],
  );
  const phaseStatus = solution ? windowStatus(windows[0], solution) : null;

  const [selectedWindow, setSelectedWindow] = useState(0);
  const destKey = dest?.index ?? -1;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset only on destination change, not on selection.
  useEffect(() => setSelectedWindow(0), [destKey]);
  const selIdx = Math.min(selectedWindow, Math.max(0, windows.length - 1));
  const selectedPorkchop: PorkchopResult =
    selIdx === 0
      ? baseResult
      : (results[selIdx] ?? { grid: null, status: "pending" });

  // The reach costs move with nothing finer than a game day.
  const reachRecomputeUt = kspCalendar().day;
  const reachUtBucket = Math.floor(nowUt / reachRecomputeUt);

  // Keyed on a coarse view time so a list of closed-form solves stays off the per-frame path.
  const coplanarReach = useMemo(
    () =>
      origin && parkingRadius != null && Number.isFinite(parkingRadius)
        ? reachEntries({
            origin,
            bodies,
            poses,
            parkingRadius,
            nowUt: reachUtBucket * reachRecomputeUt,
          })
        : [],
    [origin, bodies, poses, parkingRadius, reachUtBucket, reachRecomputeUt],
  );

  const reach = (
    departure
      ? reachFromPorkchops(
          coplanarReach,
          new Map(
            [...nextGrids.results].map(([index, result]) => [
              index,
              result.grid,
            ]),
          ),
          departure,
        )
      : coplanarReach
  )
    .map((entry) =>
      answered(nextGrids.results.get(entry.body.index))
        ? entry
        : {
            ...entry,
            ejectionDeltaV: null,
            captureDeltaV: null,
            totalDeltaV: null,
          },
    )
    .sort(cheapestFirst);

  if ((!orbit && !noFlight) || !origin) {
    return (
      <Panel
        panelTitle="Transfer Window"
        sections={
          <Section>
            <Placeholder>
              {orbitConfirmedAbsent
                ? "No parking orbit: the vessel reports it is not in one."
                : "Waiting for vessel orbit..."}
            </Placeholder>
          </Section>
        }
      />
    );
  }
  if (dests.length === 0 || !dest) {
    return (
      <Panel
        panelTitle="Transfer Window"
        sections={
          <Section>
            <Placeholder>
              No transfer destinations. {origin.name ?? "The origin body"} has
              no sibling bodies to transfer to.
            </Placeholder>
          </Section>
        }
      />
    );
  }

  return (
    <Panel
      panelTitle="Transfer Window"
      sections={
        <Section>
          {nextGrids.feeds}
          <Body>
            {noFlight && (
              <Cluster>
                <FieldLabel htmlFor="transfer-origin">Start from</FieldLabel>
                <Select
                  id="transfer-origin"
                  fit
                  value={origin.index}
                  onChange={(e) => {
                    setPickedOriginIndex(Number(e.target.value));
                    setAltitudeKmText(null);
                  }}
                >
                  {originChoices.map((b) => (
                    <option key={b.index} value={b.index}>
                      {bodyLabel(b)}
                    </option>
                  ))}
                </Select>
                <FieldLabel htmlFor="transfer-altitude">
                  Parking altitude (km)
                </FieldLabel>
                <Input
                  id="transfer-altitude"
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step={1}
                  value={altitudeKmText ?? String(defaultAltitudeKm)}
                  onChange={(e) => setAltitudeKmText(e.target.value)}
                  style={{ width: "8ch" }}
                />
              </Cluster>
            )}
            <ReachList
              entries={reach}
              nextWindows={nextWindows}
              originName={origin.name ?? "here"}
              budgetDeltaV={budgetDeltaV}
              budgetWorked={budgetWorked}
              reserveDeltaV={reserveDeltaV}
              budgetHeld={budgetHeld}
              selectedIndex={dest.index}
              onSelect={setDestIndex}
              budgetHeldSince={budgetHeldSince}
              budgetGap={budgetGap}
              orbitMarking={orbitMarking}
            />
            {/* Container-queried on the body's own width. Renders whether or not a transfer solves, so the destination select stays reachable. */}
            <ContentGrid>
              <LeftCol>
                {solution && phaseStatus ? (
                  <NowRow>
                    <PhaseDial solution={solution} status={phaseStatus} />
                    <NowFacts>
                      <Cluster justify="between">
                        <NowLabel>Current phase</NowLabel>
                        {/* Only the verdict is announced: the phase moves every frame. */}
                        <Badge tone={STATUS_SEVERITY[phaseStatus]} live>
                          {STATUS_LABEL[phaseStatus]}
                        </Badge>
                      </Cluster>
                      <NowValue>
                        <Unit
                          value={ephemerisFigure(
                            value("°", solution.currentPhaseDeg),
                          )}
                          decimals={1}
                        />
                        <Muted>
                          {" / ideal "}
                          <Unit
                            value={ephemerisFigure(
                              value("°", solution.idealPhaseDeg),
                            )}
                            decimals={1}
                          />
                        </Muted>
                      </NowValue>
                    </NowFacts>
                  </NowRow>
                ) : (
                  <Placeholder>Waiting for orbital elements...</Placeholder>
                )}

                <WindowsList
                  windows={windows}
                  selectedIndex={selIdx}
                  onSelect={setSelectedWindow}
                  orbitMarking={orbitMarking}
                  ephemerisFigure={ephemerisFigure}
                  destPicker={
                    // Label and select are direct children of SectionHead so the select's narrow-width rule sizes correctly; the heading IS the control's label.
                    <>
                      <FieldLabel htmlFor="transfer-dest">
                        <ListTitle as="span">Windows to</ListTitle>
                      </FieldLabel>
                      <RouteSelect
                        id="transfer-dest"
                        value={dest.index}
                        onChange={(e) => setDestIndex(Number(e.target.value))}
                      >
                        {dests.map((d) => (
                          <option key={d.index} value={d.index}>
                            {bodyLabel(d)}
                          </option>
                        ))}
                      </RouteSelect>
                    </>
                  }
                  createAlarm={
                    createAlarm
                      ? (departureUt) =>
                          createAlarm({
                            name: `Transfer: ${bodyLabel(origin)} to ${bodyLabel(dest)}`,
                            trigger: {
                              kind: "time",
                              ut: departureUt,
                              leadSeconds,
                            },
                          })
                      : null
                  }
                />
              </LeftCol>

              {showPorkchop &&
                (selectedPorkchop.grid ? (
                  <Porkchop grid={selectedPorkchop.grid} nowUt={nowUt} />
                ) : (
                  <PorkchopUnknown result={selectedPorkchop} />
                ))}
            </ContentGrid>
          </Body>
        </Section>
      }
    />
  );
}

registerComponent<TransferWindowConfig>({
  id: "transfer-window",
  name: "Transfer Window",
  description: "Transfer windows and Δv to other planets and moons.",
  tags: ["telemetry", "planning"],
  defaultSize: { w: 12, h: 20 },
  minSize: { w: 6, h: 10 },
  component: TransferWindowComponent,
  channels: topics.channels,
  ...read,
  defaultConfig: { showPorkchop: true, leadHours: 6, reserveDeltaV: 0 },
  actions: transferWindowActions,
  pushable: true,
});

export { TransferWindowComponent };
