import { AugmentSlot } from "@ksp-gonogo/core";
import {
  type UseCommandResult,
  useViewClockOptional,
} from "@ksp-gonogo/sitrep-client";
import type { CatalogEntry } from "@ksp-gonogo/sitrep-sdk";
import {
  Button,
  type CommandButtonHandle,
  commandGateSentence,
  SelectableRow,
  Text,
  Unit,
} from "@ksp-gonogo/ui-kit";
import { useEffect, useId, useRef, useState } from "react";
import { useCraftKey } from "../FlightPlan/craftPlan";
import {
  craftId,
  planLaunch,
  useAppliedPlanId,
  useFlightPlan,
  useLoadedSave,
  useOpenEditorPlan,
} from "../FlightPlan/planStore";
import { ArmedButton } from "./ArmedButton";
import {
  CraftDiagram,
  LiveCraftDiagram,
  LiveCraftStages,
  SavedCraftDiagram,
  SavedCraftStages,
} from "./CraftDiagram";
import { CrewPicker } from "./CrewPicker";
import { type CrewMember, crewReading } from "./crew";
import { FlyVesselMenu } from "./FlyVesselMenu";
import { PlanMismatchLaunch } from "./PlanMismatch";
import {
  isPadTaken,
  type LaunchSiteEntry,
  occupancyText,
  padBodyName,
  padKindLabel,
} from "./pads";
import { ShipPicker } from "./ShipPicker";
import {
  EDITOR_CRAFT_KEY,
  type LiveEditorCraft,
  launchFacilityArg,
  type PadCraft,
} from "./ships";
import type { LaunchDirectorSlotContext } from "./slots";
import {
  CraftMapLayout,
  EmptyNote,
  LaunchControls,
  PadActions,
  PadAside,
  PadCard,
  PadColumn,
  PadDetail,
  PadDetails,
  PadList,
  PadMeta,
  PadName,
  PadOccupancy,
  SectionLabel,
} from "./styles";

interface PadSectionProps {
  pads: readonly LaunchSiteEntry[];
  activePad: LaunchSiteEntry | undefined;
  onPickPad: (name: string) => void;
  /** Names of the bodies away from the home world, by `trackingStation.bodies` index. */
  awayBodies: ReadonlyMap<number, string>;
  padCraft: readonly PadCraft[];
  /** False while the saved-craft list has never arrived, which is not an empty pad. */
  craftKnown: boolean;
  crew: CrewMember[] | null;
  selectedShip: string | null;
  onSelectShip: (name: string | null) => void;
  selectedCrew: ReadonlySet<string>;
  onToggleCrew: (name: string) => void;
  fundsAvailable: number;
  funds: number | undefined;
  /** The tile's height in grid rows; decides whether the crew grid stands open. */
  rows: number;
  /** The tile is large enough to draw the picked craft's side view beside the craft list. */
  split: boolean;
  /** Too narrow for a pad's name and its occupancy on one line, so the occupancy sits beneath. */
  narrow: boolean;
  launchCmd: CommandButtonHandle & Pick<UseCommandResult, "check">;
  launchEditorCmd: CommandButtonHandle & Pick<UseCommandResult, "check">;
  /** The craft open in the editor, listed first; null outside an editor. */
  liveCraft: LiveEditorCraft | null;
  /** Recovers the vessel on a pad by id, which the pad's occupant is not the active craft for. */
  recoverVesselCmd: CommandButtonHandle;
  revertEditorCmd: CommandButtonHandle;
  switchCmd: CommandButtonHandle;
  /** The fleet the operator can fly from here, none when the roster has not arrived. */
  flyable: readonly CatalogEntry[];
  slotContext: LaunchDirectorSlotContext;
}

/**
 * The pads, and what the operator can do with the one they have opened. A pad
 * an Uplink knows more about says so through `launch-director.pad`; an open
 * pad's picker is the craft list narrowed to this site's editor.
 */
export function PadSection(props: PadSectionProps) {
  const {
    pads,
    activePad,
    onPickPad,
    awayBodies,
    funds,
    slotContext,
    flyable,
    switchCmd,
    narrow,
  } = props;
  const detailRef = useRef<HTMLDivElement | null>(null);
  /* The room a pad's open detail took, kept under it after a pick further down so the pressed pad stays under the pointer. */
  const [heldGap, setHeldGap] = useState<{
    pad: string;
    height: number;
  } | null>(null);
  return (
    <>
      {flyable.length > 0 && (
        <FlyVesselMenu vessels={flyable} switchCmd={switchCmd} />
      )}
      <SectionLabel>Pads</SectionLabel>
      {pads.length === 0 ? (
        <EmptyNote>No launch sites reported</EmptyNote>
      ) : (
        <PadList
          data-pad-list
          onMouseLeave={() => setHeldGap(null)}
          onBlur={(event) => {
            if (
              !event.currentTarget.contains(event.relatedTarget as Node | null)
            ) {
              setHeldGap(null);
            }
          }}
        >
          {pads.map((site, index) => {
            const expanded = site.name === activePad?.name;
            const bodyName = padBodyName(site, awayBodies);
            return (
              <PadCard key={site.name}>
                <SelectableRow
                  layout={narrow ? "stack" : "split"}
                  gap="related"
                  selectedLook="outline"
                  data-pad-row
                  selected={expanded}
                  onClick={() => {
                    const openAt = pads.findIndex(
                      (p) => p.name === activePad?.name,
                    );
                    const height = detailRef.current?.offsetHeight ?? 0;
                    setHeldGap(
                      !expanded && openAt !== -1 && openAt < index && height > 0
                        ? { pad: pads[openAt].name, height }
                        : null,
                    );
                    onPickPad(site.name);
                  }}
                >
                  <PadMeta>
                    <PadName>{site.displayName}</PadName>
                    <PadDetails>
                      {padKindLabel(site.facility)}
                      {bodyName ? ` · ${bodyName}` : ""}
                      {site.isStock === false ? " · Modded" : ""}
                    </PadDetails>
                    {site.latitude && site.longitude && (
                      <PadDetails>
                        <Unit value={site.latitude} decimals={2} />{" "}
                        <Unit value={site.longitude} decimals={2} />
                      </PadDetails>
                    )}
                  </PadMeta>
                  <PadOccupancy
                    $occupied={isPadTaken(site) ? true : site.occupied}
                    $stacked={narrow}
                  >
                    {occupancyText(site)}
                  </PadOccupancy>
                </SelectableRow>
                <PadAside>
                  {!expanded && (
                    <FlyOccupant
                      site={site}
                      flyable={flyable}
                      switchCmd={switchCmd}
                    />
                  )}
                  <AugmentSlot
                    name="launch-director.pad"
                    props={{
                      siteName: site.name,
                      displayName: site.displayName,
                      editorFacility: site.facility,
                      occupied: site.occupied,
                      occupantName: site.occupantName,
                      expanded,
                      funds,
                    }}
                  />
                </PadAside>
                {expanded && (
                  <PadDetail ref={detailRef}>
                    <OpenPad {...props} site={site} />
                  </PadDetail>
                )}
                {!expanded && heldGap?.pad === site.name && (
                  <div aria-hidden="true" style={{ height: heldGap.height }} />
                )}
              </PadCard>
            );
          })}
        </PadList>
      )}
      {/* Pre-launch checklist augments. */}
      <AugmentSlot name="launch-director.preflight" props={slotContext} />
    </>
  );
}

/** What the opened pad offers: act on the vessel standing on it, or pick a craft and crew to launch. */
function OpenPad({
  site,
  padCraft,
  craftKnown,
  crew,
  selectedShip,
  onSelectShip,
  selectedCrew,
  onToggleCrew,
  fundsAvailable,
  rows,
  split,
  launchCmd,
  launchEditorCmd,
  liveCraft,
  recoverVesselCmd,
  revertEditorCmd,
  flyable,
  switchCmd,
}: PadSectionProps & { site: LaunchSiteEntry }) {
  if (site.occupied === true) {
    // The craft on a runway came from the SPH; anything else is taken to be a pad's VAB craft.
    const editor = site.facility === "SPH" ? "SPH" : "VAB";
    return (
      <PadActions>
        <FlyOccupant site={site} flyable={flyable} switchCmd={switchCmd} />
        {/* The vessel on a pad is not the active one, so it is recovered by its id. */}
        {site.occupantId !== null && (
          <ArmedButton
            bindAs="recover"
            kind="recover"
            handle={recoverVesselCmd}
            args={{ vesselId: site.occupantId }}
            commandLabel="Recover"
            label="Recover"
            confirmLabel="Confirm recover"
          />
        )}
        <ArmedButton
          bindAs="revert-to-editor"
          kind="revert"
          handle={revertEditorCmd}
          args={{ editor: editor.toLowerCase() }}
          commandLabel={`Revert to ${editor}`}
          label={`Revert to ${editor}`}
          confirmLabel="Confirm revert"
        />
        <LaunchControls>
          <BlockedLaunch
            reason={`${padKindLabel(site.facility)} is occupied`}
          />
        </LaunchControls>
      </PadActions>
    );
  }
  if (
    !craftKnown &&
    liveCraft === null &&
    site.standing.length === 0 &&
    site.launchable === null
  ) {
    return (
      <>
        <EmptyNote>Awaiting saved-craft telemetry</EmptyNote>
        <LaunchControls>
          <BlockedLaunch reason="No saved craft yet" />
        </LaunchControls>
      </>
    );
  }
  if (
    padCraft.length === 0 &&
    liveCraft === null &&
    site.standing.length === 0
  ) {
    return (
      <>
        {/* A limited site may have saved designs, none of them ready to launch from it. */}
        {site.launchable === null && (
          <EmptyNote>
            No saved craft for this {padKindLabel(site.facility).toLowerCase()}
          </EmptyNote>
        )}
        <LaunchControls>
          <BlockedLaunch reason="No craft to launch" />
        </LaunchControls>
      </>
    );
  }
  const liveSelected = liveCraft !== null && selectedShip === EDITOR_CRAFT_KEY;
  const ship =
    selectedShip && !liveSelected
      ? padCraft.find((s) => s.file === selectedShip)
      : undefined;
  /**
   * The selection minus anyone the roster no longer calls available: the mod
   * skips a name it cannot seat without refusing, so "(3 crew)" could fly two.
   */
  const manifest = (crew ?? [])
    .filter((k) => crewReading(k) === "available" && selectedCrew.has(k.name))
    .map((k) => k.name);
  /** The crew the picked craft still needs when it cannot fly unmanned, so the control is withheld rather than offering an unmanned launch the game refuses. */
  const crewShort =
    ship !== undefined &&
    ship.canFlyUnmanned === false &&
    ship.minimumCrew !== null &&
    ship.minimumCrew > manifest.length
      ? ship.minimumCrew
      : null;
  /** The game seats a named kerbal only while a seat is free and leaves the rest ashore without refusing, so the control is withheld rather than launching short of the selection. */
  const crewOver =
    ship !== undefined &&
    ship.crewSeats !== null &&
    manifest.length > ship.crewSeats
      ? manifest.length - ship.crewSeats
      : null;
  const launchBlocked =
    crewShort !== null
      ? `Pick at least ${crewShort} crew to launch ${ship?.name}`
      : crewOver !== null
        ? `${manifest.length} crew selected for ${ship?.crewSeats} ${ship?.crewSeats === 1 ? "seat" : "seats"}: deselect ${crewOver}`
        : null;
  const picker = (
    <ShipPicker
      padCraft={padCraft}
      selectedShip={selectedShip}
      onSelectShip={onSelectShip}
      fundsAvailable={fundsAvailable}
      freeCrew={
        crew === null
          ? null
          : crew.filter((k) => crewReading(k) === "available").length
      }
      showLaunched={split}
      liveCraft={liveCraft}
      gateReason={(craft) => {
        const gate = launchCmd.gateFor?.({
          shipName: craft.launchName,
          facility: launchFacilityArg(craft),
          site: site.name,
          crew: [],
        });
        return gate?.blocked ? commandGateSentence(gate) : null;
      }}
      detail={
        liveSelected && liveCraft ? (
          <PadColumn>
            <LaunchControls>
              <LaunchEditorAction
                handle={launchEditorCmd}
                site={site.name}
                craftName={liveCraft.name}
              />
            </LaunchControls>
            {!split && <LiveCraftStages />}
          </PadColumn>
        ) : (
          ship && (
            <PadColumn>
              <CrewPicker
                crew={crew}
                selectedCrew={selectedCrew}
                manifestSize={manifest.length}
                seats={ship.crewSeats}
                onToggleCrew={onToggleCrew}
                rows={rows}
              />
              <LaunchControls>
                <LaunchAction
                  handle={launchCmd}
                  args={{
                    shipName: ship.launchName,
                    facility: launchFacilityArg(ship),
                    site: site.name,
                    crew: manifest,
                  }}
                  shipName={ship.name}
                  crewCount={manifest.length}
                  blockedReason={launchBlocked}
                />
              </LaunchControls>
              {!split && ship.onFile && (
                <SavedCraftStages
                  key={`${launchFacilityArg(ship)}/${ship.file}`}
                  facility={launchFacilityArg(ship)}
                  file={ship.file}
                />
              )}
            </PadColumn>
          )
        )
      }
    />
  );
  const pickPrompt =
    ship || liveSelected ? null : (
      <LaunchControls>
        <BlockedLaunch reason="Pick a craft to launch" />
      </LaunchControls>
    );
  if (!split) {
    return (
      <>
        {picker}
        {pickPrompt}
      </>
    );
  }
  return (
    <CraftMapLayout data-craft-map-layout="">
      <PadColumn>
        {picker}
        {pickPrompt}
      </PadColumn>
      {ship && !ship.onFile ? null : ship ? (
        <SavedCraftDiagram
          key={`${launchFacilityArg(ship)}/${ship.file}`}
          facility={launchFacilityArg(ship)}
          file={ship.file}
        />
      ) : liveSelected ? (
        <LiveCraftDiagram />
      ) : (
        <CraftDiagram topology={undefined} />
      )}
    </CraftMapLayout>
  );
}

/**
 * The primary control on an occupied pad or runway: flies the vessel standing
 * there, through the same switch command as the fleet menu. Drawn only when
 * the roster lists the occupant, since a vessel the roster does not know
 * cannot be switched to.
 */
function FlyOccupant({
  site,
  flyable,
  switchCmd,
}: {
  site: LaunchSiteEntry;
  flyable: readonly CatalogEntry[];
  switchCmd: CommandButtonHandle;
}) {
  if (site.occupied !== true || site.occupantId === null) return null;
  const vessel = flyable.find((v) => v.vesselId === site.occupantId);
  if (!vessel) return null;
  return (
    <Button
      variant="primary"
      tone="go"
      data-fly-occupant
      command={switchCmd.with(
        { vesselId: vessel.vesselId },
        { label: `Fly ${vessel.name}` },
      )}
    >
      {`Fly ${vessel.name}`}
    </Button>
  );
}

/**
 * The launch control. It asks the mod whether this launch would be refused
 * whenever the craft, the pad or the crew changes, so a centre that may not
 * launch from this pad sees the control dark with the mod's reason before it
 * presses anything. A reason of the widget's own (crew short of or over the
 * seats) darkens it first and is written beside it.
 */
function LaunchAction({
  handle,
  args,
  shipName,
  crewCount,
  blockedReason,
}: {
  handle: PadSectionProps["launchCmd"];
  args: { shipName: string; facility: string; site: string; crew: string[] };
  shipName: string;
  crewCount: number;
  blockedReason: string | null;
}) {
  const { check } = handle;
  const choice = JSON.stringify(args);
  const save = useLoadedSave();
  const clock = useViewClockOptional();
  const craft = craftId(args.facility === "SPH" ? "SPH" : "VAB", shipName);
  const open = useOpenEditorPlan(save);
  const own = useAppliedPlanId(
    save === undefined ? undefined : { save, craft },
  );
  const openPlan = useFlightPlan(open?.planId);
  const launching = (plan: "none" | "open" | undefined) => {
    if (save === undefined) return;
    planLaunch({
      save,
      craft,
      ...(plan === undefined
        ? {}
        : { planId: plan === "none" ? "none" : open?.planId }),
      ut: clock?.confirmedEdgeUt(),
    });
  };
  const mismatch =
    open !== undefined &&
    open.craft !== craft &&
    own === undefined &&
    openPlan !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the choice, serialised, is the trigger
  useEffect(() => {
    if (blockedReason === null) void check?.(args);
  }, [check, choice, blockedReason]);
  if (blockedReason !== null) {
    return (
      <BlockedLaunch label={`Launch ${shipName}`} reason={blockedReason} />
    );
  }
  const label =
    crewCount > 0
      ? `Launch ${shipName} (${crewCount} crew)`
      : `Launch ${shipName} unmanned`;
  if (mismatch) {
    return (
      <PlanMismatchLaunch
        key={choice}
        label={label}
        ask={{
          handle,
          args,
          shipName,
          planName: openPlan.name,
          madeFor: open.craft,
          onSend: launching,
        }}
      />
    );
  }
  return (
    <ArmedButton
      bindAs="launch"
      kind="launch"
      handle={handle}
      args={args}
      commandLabel={`Launch ${shipName}`}
      label={label}
      confirmLabel="Confirm launch"
      onSend={() => launching(undefined)}
    />
  );
}

/**
 * The launch control for the craft open in the editor. It asks the mod
 * whether this launch would be refused whenever the pad changes, and the game
 * itself judges the craft's parts, funds and crew once it is sent.
 */
function LaunchEditorAction({
  handle,
  site,
  craftName,
}: {
  handle: PadSectionProps["launchEditorCmd"];
  site: string;
  craftName: string;
}) {
  const { check } = handle;
  const args = { site };
  const key = useCraftKey();
  const clock = useViewClockOptional();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the site is the trigger
  useEffect(() => {
    void check?.(args);
  }, [check, site]);
  return (
    <ArmedButton
      bindAs="launch"
      kind="launch"
      handle={handle}
      args={args}
      commandLabel={`Launch ${craftName}`}
      label={`Launch ${craftName}`}
      confirmLabel="Confirm launch"
      onSend={() => {
        /* The vessel that arrives takes the plan of the craft being built. */
        if (key) planLaunch({ ...key, ut: clock?.confirmedEdgeUt() });
      }}
    />
  );
}

/** The launch control dark, with what is missing written beside it. It carries no command, so nothing can be sent from it. */
function BlockedLaunch({
  label = "Launch",
  reason,
}: {
  label?: string;
  reason: string;
}) {
  const reasonId = useId();
  return (
    <>
      <Button
        type="button"
        variant="primary"
        disabled
        disabledReason={reason}
        aria-describedby={reasonId}
      >
        {label}
      </Button>
      <Text level="muted" size="xs" id={reasonId}>
        {reason}
      </Text>
    </>
  );
}
