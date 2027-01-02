import type { ComponentProps } from "@ksp-gonogo/core";
import { useGameContext, useTelemetry } from "@ksp-gonogo/core";
import {
  KSP_EDITOR_FACILITY_NAMES,
  readingOf,
  stillTrue,
  VesselType,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import { Panel, Section, Tooltip, Unit } from "@ksp-gonogo/ui-kit";
import { useEffect, useMemo, useState } from "react";
import { magnitudeOf } from "../shared/magnitude";
import { BoundPresses } from "./actions";
import { CRAFT_MAP_MIN_COLS, CRAFT_MAP_MIN_ROWS } from "./CraftDiagram";
import { parseCrew } from "./crew";
import { InFlightPanel } from "./InFlightPanel";
import { LastRecovery } from "./LastRecovery";
import { PadSection } from "./PadSection";
import {
  type PlanMismatchAsk,
  PlanMismatchAskContext,
  PlanMismatchWarning,
} from "./PlanMismatch";
import {
  awayBodyNames,
  isPadTaken,
  isPadUnreported,
  orderPads,
  padSummary,
  parseLaunchSites,
} from "./pads";
import {
  craftForPad,
  EDITOR_CRAFT_KEY,
  liveEditorCraft,
  padList,
  parseSavedShips,
  sortByLastLaunched,
} from "./ships";
import type { LaunchDirectorSlotContext } from "./slots";
import { FundsReadout } from "./styles";
import { TrackingStationPanel } from "./TrackingStationPanel";
import { useFlightState } from "./useFlightState";
import { useLaunchCommands } from "./useLaunchCommands";

export type LaunchDirectorConfig = Record<string, never>;

/** Below this a pad's name and its occupancy no longer fit on one line. */
const NARROW_MAX_COLS = 5;

const SUBTITLE_STYLE = {
  fontSize: "var(--font-size-compact)",
  color: "var(--color-text-faint)",
} as const;

export function LaunchDirectorComponent({
  h,
  w,
}: Readonly<ComponentProps<LaunchDirectorConfig>>) {
  /**
   * The pad's paperwork: craft files, the roster and unlocked sites change only
   * on events, so the last set received is still the answer.
   */
  const savedShipsRaw = stillTrue(
    useTelemetry("spaceCenter.savedShips"),
    undefined,
  );
  const crewRosterRaw = stillTrue(
    useTelemetry("spaceCenter.crewRoster"),
    undefined,
  );
  /**
   * The scene is a fact of the same kind, and it picks which panel renders: a
   * withheld scene would offer a launch while a vessel is up.
   */
  const sceneRecord = stillTrue(useTelemetry("spaceCenter.scene"), undefined);
  const launchSite = sceneRecord?.launchSite as string | undefined;
  // The raw per-site array, not `spaceCenter.state`, which collapses the list to the one entry carrying occupancy.
  const launchSitesRaw = stillTrue(
    useTelemetry("spaceCenter.launchSites"),
    undefined,
  );
  // A site names its body by index; the body catalogue is a fact, so a held one still answers.
  const bodies = stillTrue(useTelemetry("trackingStation.bodies"), undefined);
  const awayBodies = useMemo(
    () => awayBodyNames(bodies?.bodies ?? []),
    [bodies],
  );
  const roster = stillTrue(useTelemetry("trackingStation.catalog"), undefined);
  const flyable = useMemo(
    () =>
      (roster?.entries ?? []).filter(
        (v) => v.vesselType !== VesselType.SpaceObject,
      ),
    [roster],
  );
  /**
   * The balance decides which craft are launchable, and that verdict is spent,
   * not read. Funds move while nobody looks, so a held balance is withheld.
   */
  const careerReading = useTelemetry("career.status");
  const heldOrCurrentFunds = magnitudeOf(
    stillTrue(careerReading, undefined)?.balances?.funds,
  );
  const careerFunds =
    careerReading.state === "observed" ? heldOrCurrentFunds : null;
  // Drawn as the whole field reading, so a held balance stays on screen with the Unit's own mark.
  const fundsReading = readingOf(careerReading, () =>
    // The game's own readout drops the fraction.
    heldOrCurrentFunds === null
      ? undefined
      : value("funds", Math.trunc(heldOrCurrentFunds)),
  );
  const hasFunds = stillTrue(careerReading, undefined)?.balances?.funds != null;
  const fundsHeld = careerReading.state === "held";
  const { chargesFunds } = useGameContext();
  const lastRecovery = stillTrue(
    useTelemetry("recovery.lastSummary"),
    undefined,
  );
  // The craft open in the VAB or SPH: a fact until the editor closes, so a held sample still names it.
  const editorCraftRaw = stillTrue(useTelemetry("editor.craft"), undefined);
  const flight = useFlightState();
  const {
    boundPresses,
    launchCmd,
    launchEditorCmd,
    recoverCmd,
    recoverVesselCmd,
    revertLaunchCmd,
    revertEditorCmd,
    toTrackingCmd,
    toSpaceCenterCmd,
    switchCmd,
    quicksaveCmd,
    quickloadCmd,
  } = useLaunchCommands();

  const ships = parseSavedShips(savedShipsRaw);
  const crew = parseCrew(crewRosterRaw);
  const launchSites = parseLaunchSites(launchSitesRaw);
  // In the order the operator should read them: something on it first.
  const pads = useMemo(() => orderPads(launchSites ?? []), [launchSites]);

  const [planAsk, setPlanAsk] = useState<PlanMismatchAsk | null>(null);
  const [selectedShip, setSelectedShip] = useState<string | null>(null);
  // Which pad row is open; null means the first pad in prioritised order stands in. Derived, so a pad that leaves cannot leave a dead selection.
  const [pickedPad, setPickedPad] = useState<string | null>(null);
  const [selectedCrew, setSelectedCrew] = useState<Set<string>>(new Set());
  const activePad = pads.find((p) => p.name === pickedPad) ?? pads[0];
  const selectedSite = activePad?.name ?? "";
  const scene = sceneRecord?.scene;

  // A craft is judged against the last balance received, held or live. A balance that never arrived judges nothing: not knowing it is not knowing a craft is unaffordable. Sandbox and science charge nothing.
  const fundsAvailable =
    chargesFunds && heldOrCurrentFunds !== null
      ? heldOrCurrentFunds
      : Number.POSITIVE_INFINITY;

  const rows = h ?? 9;
  const cols = w ?? 7;
  const showSubtitle = rows >= 4;
  // A large tile draws the picked craft beside the list, which is then in launch order.
  const showCraftMap = cols >= CRAFT_MAP_MIN_COLS && rows >= CRAFT_MAP_MIN_ROWS;
  const launchable = craftForPad(activePad, ships);
  // Offered only against a pad its editor launches from, so a runway list never offers a VAB craft.
  const editorFacility =
    scene === "Editor" && editorCraftRaw
      ? KSP_EDITOR_FACILITY_NAMES.get(editorCraftRaw.facility)
      : undefined;
  // A site that takes only certain vehicles cannot take the craft in the editor.
  const liveCraft =
    editorFacility &&
    (!activePad ||
      (activePad.facility === editorFacility && activePad.launchable === null))
      ? liveEditorCraft({
          name: editorCraftRaw?.name ?? "",
          facility: editorFacility,
          mass: editorCraftRaw?.mass ?? null,
        })
      : null;
  const liveKey =
    liveCraft === null ? null : `${editorFacility}/${liveCraft.name}`;
  // The open craft is the one the operator most likely means to launch, so it is picked when the editor opens or the craft changes.
  useEffect(() => {
    if (liveKey !== null) setSelectedShip(EDITOR_CRAFT_KEY);
  }, [liveKey]);
  const padCraft = padList(
    activePad,
    showCraftMap ? sortByLastLaunched(launchable) : launchable,
  );
  // A standing vehicle is what its pad is there to launch, so it is picked each time the pad opens.
  const standingKey = padCraft[0]?.standing ? padCraft[0].file : null;
  const [padOpenings, setPadOpenings] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the pad and the opening are triggers
  useEffect(() => {
    if (standingKey !== null) setSelectedShip(standingKey);
  }, [standingKey, selectedSite, padOpenings]);

  // Plain object, not a hook, so it can sit above the early return.
  const slotContext: LaunchDirectorSlotContext = {
    scene: scene ?? undefined,
    selectedShip,
    selectedSite,
    selectedCrew: Array.from(selectedCrew),
    funds: careerFunds ?? undefined,
  };

  const inFlight = scene === "Flight";
  const inTrackingStation = scene === "TrackingStation";
  const awayFromPad = inFlight || inTrackingStation;
  useEffect(() => {
    if (awayFromPad) setPlanAsk(null);
  }, [awayFromPad]);

  // The pads are the subject, so their absence is what empties the panel.
  if (launchSites === null && !inFlight && !inTrackingStation) {
    return (
      <Panel
        panelTitle="LAUNCH & RECOVERY"
        compactTitle={["LAUNCH & REC", "LAUNCH"]}
        sections={
          showSubtitle ? (
            <Section full>
              <div role="status" style={SUBTITLE_STYLE}>
                Awaiting launch-pad telemetry
              </div>
            </Section>
          ) : null
        }
      />
    );
  }

  const activeName =
    flight.vesselName ?? activePad?.occupantName ?? "(unnamed)";

  return (
    <BoundPresses.Provider value={boundPresses}>
      <PlanMismatchAskContext.Provider value={setPlanAsk}>
        <Panel
          panelTitle="LAUNCH & RECOVERY"
          compactTitle={["LAUNCH & REC", "LAUNCH"]}
          sections={
            planAsk && !awayFromPad
              ? [
                  <Section key="plan-ask" full>
                    <PlanMismatchWarning
                      ask={planAsk}
                      onClose={() => setPlanAsk(null)}
                      dense={cols <= NARROW_MAX_COLS}
                    />
                  </Section>,
                ]
              : [
                  showSubtitle ? (
                    <Section key="summary" full>
                      <div
                        role="status"
                        aria-live="polite"
                        style={SUBTITLE_STYLE}
                      >
                        {inTrackingStation
                          ? "In the Tracking Station"
                          : inFlight && flight.noActiveVessel
                            ? "No active vessel"
                            : inFlight
                              ? `${flight.lostEntry ? "" : "In flight: "}${activeName}${launchSite && cols >= 6 ? ` · from ${launchSite}` : ""}`
                              : padSummary({
                                  pads: pads.length,
                                  occupied: pads.filter(isPadTaken).length,
                                  unreported:
                                    pads.filter(isPadUnreported).length,
                                })}
                        {hasFunds && (
                          <Tooltip
                            text={
                              fundsHeld
                                ? "Last balance received"
                                : "Available funds"
                            }
                            focusable
                          >
                            <FundsReadout>
                              · <Unit value={fundsReading} />
                            </FundsReadout>
                          </Tooltip>
                        )}
                        {/* The balance is required beside a spend control. */}
                        {!hasFunds && chargesFunds && (
                          <Tooltip
                            text="No funds balance has arrived"
                            focusable
                          >
                            <FundsReadout>· funds unknown</FundsReadout>
                          </Tooltip>
                        )}
                      </div>
                    </Section>
                  ) : null,
                  !inFlight && !inTrackingStation && lastRecovery ? (
                    <Section key="recovery" full>
                      <LastRecovery report={lastRecovery} />
                    </Section>
                  ) : null,
                  <Section key="pads">
                    {inTrackingStation ? (
                      <TrackingStationPanel
                        toSpaceCenterCmd={toSpaceCenterCmd}
                        switchCmd={switchCmd}
                      />
                    ) : inFlight ? (
                      <InFlightPanel
                        missionTime={flight.missionTime}
                        lostContact={flight.lostEntry}
                        altitude={flight.altitude}
                        crashInProgress={flight.crashInProgress}
                        noActiveVessel={flight.noActiveVessel}
                        crewOutside={flight.crewOutside}
                        availableVessels={flight.availableVessels}
                        distanceOf={flight.distanceOf}
                        recoverCmd={recoverCmd}
                        revertLaunchCmd={revertLaunchCmd}
                        revertEditorCmd={revertEditorCmd}
                        toTrackingCmd={toTrackingCmd}
                        toSpaceCenterCmd={toSpaceCenterCmd}
                        switchCmd={switchCmd}
                        quicksaveCmd={quicksaveCmd}
                        quickloadCmd={quickloadCmd}
                      />
                    ) : (
                      <PadSection
                        pads={pads}
                        awayBodies={awayBodies}
                        activePad={activePad}
                        onPickPad={(name) => {
                          setPickedPad(name);
                          setPadOpenings((n) => n + 1);
                          setSelectedShip(null);
                          setSelectedCrew(new Set());
                        }}
                        padCraft={padCraft}
                        craftKnown={ships !== null}
                        crew={crew}
                        selectedShip={selectedShip}
                        onSelectShip={(name) => {
                          setSelectedShip(name);
                          setSelectedCrew(new Set());
                        }}
                        selectedCrew={selectedCrew}
                        onToggleCrew={(name) =>
                          setSelectedCrew((prev) => {
                            const next = new Set(prev);
                            if (next.has(name)) next.delete(name);
                            else next.add(name);
                            return next;
                          })
                        }
                        fundsAvailable={fundsAvailable}
                        funds={careerFunds ?? undefined}
                        rows={rows}
                        split={showCraftMap}
                        narrow={cols <= NARROW_MAX_COLS}
                        launchCmd={launchCmd}
                        launchEditorCmd={launchEditorCmd}
                        liveCraft={liveCraft}
                        recoverVesselCmd={recoverVesselCmd}
                        revertEditorCmd={revertEditorCmd}
                        switchCmd={switchCmd}
                        flyable={flyable}
                        slotContext={slotContext}
                      />
                    )}
                  </Section>,
                ]
          }
        />
      </PlanMismatchAskContext.Provider>
    </BoundPresses.Provider>
  );
}
