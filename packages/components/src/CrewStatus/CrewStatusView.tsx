import type { ComponentProps } from "@ksp-gonogo/core";
import {
  AugmentSlot,
  useContributions,
  useGameContext,
} from "@ksp-gonogo/core";
import { stillTrue, type Tone, VesselType } from "@ksp-gonogo/sitrep-sdk";
import {
  EmptyState,
  heldGradeOf,
  Panel,
  ReadoutCaption,
  Section,
  severityFromStreamStatus,
  useElementSize,
  useSlotBound,
} from "@ksp-gonogo/ui-kit";
import { useMemo } from "react";
import {
  AVATAR_MEASURE_SEED,
  avatarCellSizePx,
  EvaCrewList,
  renderRoster,
} from "./CrewRoster";
import type { CrewStatusConfig } from "./config";
import { toCrewNames, toCrewSeats } from "./crewNames";
import { ROW_CARD_TONE } from "./slots";
import { EvaSuitReadout, suitTank } from "./suitResources";
import { crewStatusTopics } from "./topics";

export function CrewStatusComponent(
  _props: Readonly<ComponentProps<CrewStatusConfig>>,
) {
  // A held roster is still the crew: nobody leaves the capsule because the link dropped.
  const crewReading = crewStatusTopics.useTelemetry("vessel.crew");
  const crew = stillTrue(crewReading, undefined);
  const crewRaw = crew?.crew;
  const crewCount = crew?.count;
  const crewCapacity = crew?.capacity;
  // Whether the crew is outside is a fact about the craft, so it holds while the link is quiet exactly as the roster beside it does.
  const identity = stillTrue(
    crewStatusTopics.useTelemetry("vessel.identity"),
    undefined,
  );
  const isEVA =
    identity === undefined ? undefined : identity.vesselType === VesselType.EVA;

  // Suit resources are not kept like the roster: they only fall, so a held figure is drawn marked, never as current.
  const resourcesReading = crewStatusTopics.useTelemetry("vessel.resources");
  const suitOxygen = isEVA ? suitTank(resourcesReading, "Oxygen") : undefined;
  const suitElectricCharge = isEVA
    ? suitTank(resourcesReading, "ElectricCharge")
    : undefined;

  const { ref: rosterWidthRef, size: rosterSize } =
    useElementSize<HTMLDivElement>(AVATAR_MEASURE_SEED);
  const avatarSizePx = avatarCellSizePx(rosterSize.w);

  const rowToneContributions = useContributions("crew-status.row-tone");
  const rowToneByName = useMemo(() => {
    const map = new Map<string, Tone>();
    for (const entry of rowToneContributions) {
      if (map.has(entry.crewName)) continue;
      const grade = heldGradeOf(entry.held);
      map.set(
        entry.crewName,
        grade === undefined
          ? ROW_CARD_TONE[entry.tone]
          : severityFromStreamStatus(grade),
      );
    }
    return map;
  }, [rowToneContributions]);

  // Read here as well as in the roster's own rows so the EVA solo-row check can see this kerbal's meters.
  const meterContributions = useContributions("meters");

  // Kerbals outside within physics range are part of the craft's crew, so they are listed beside who is aboard and counted with them. A kerbal that is the craft itself has its own row above.
  const evaReading = crewStatusTopics.useTelemetry("eva.crew");
  const evaCrew = stillTrue(evaReading, undefined);
  const outside = (evaCrew?.kerbals ?? []).flatMap((kerbal) =>
    kerbal.name &&
    kerbal.loaded !== false &&
    (identity?.vesselId === undefined ||
      kerbal.kerbalVesselId !== identity.vesselId)
      ? [{ kerbalVesselId: kerbal.kerbalVesselId, name: kerbal.name }]
      : [],
  );

  // With no roster ever received and no link home, the craft is not being waited on: it cannot be heard.
  const linkReading = crewStatusTopics.useTelemetry("comms.connectivity");
  const outOfContact =
    (linkReading.state === "observed" || linkReading.state === "held") &&
    linkReading.value.connected === false;

  const names = toCrewNames(crewRaw);
  const seats = toCrewSeats(crewRaw);
  const known =
    crewCount !== undefined || crewCapacity !== undefined || names.length > 0;

  // The headcount lives in the header badge; this line carries only the EVA marker.
  const crewSummary =
    known && isEVA === true
      ? "EVA"
      : outside.length > 0
        ? `${outside.length} on EVA`
        : "";

  // On EVA the header names the kerbal; with no single resolved name yet it falls back to a bare "EVA".
  const evaKerbalName =
    known && isEVA === true && names.length === 1 ? names[0] : undefined;

  const gameScene = useGameContext().scene;

  const avatarBound = useSlotBound("crew-status.avatar");
  const rowBadgesBound = useSlotBound("crew-status.row-badges");

  // A Card showing only the name the header already carries is an empty box, so it is dropped unless something else is bound to that row.
  const evaRowHasBoundContent =
    evaKerbalName !== undefined &&
    (avatarBound ||
      rowBadgesBound ||
      rowToneByName.has(evaKerbalName) ||
      meterContributions.some((entry) => entry.row === evaKerbalName));

  if (!known && !outOfContact && outside.length === 0) {
    return (
      <Panel
        panelTitle="CREW STATUS"
        compactTitle={["CREW"]}
        sections={
          <EmptyState layout="fill">
            {gameScene !== "Flight" && gameScene !== "Unknown"
              ? "No active vessel"
              : "Waiting for telemetry..."}
          </EmptyState>
        }
      />
    );
  }

  return (
    <Panel
      panelTitle="CREW STATUS"
      compactTitle={["CREW"]}
      sections={
        <Section>
          <AugmentSlot name="crew-status.summary" props={{}} />
          {evaKerbalName ? (
            <ReadoutCaption>{evaKerbalName} · EVA</ReadoutCaption>
          ) : (
            crewSummary && <ReadoutCaption>{crewSummary}</ReadoutCaption>
          )}
          <EvaSuitReadout
            oxygen={suitOxygen}
            electricCharge={suitElectricCharge}
          />
          <div ref={rosterWidthRef}>
            {renderRoster({
              known,
              outOfContact,
              crewCount: crewCount?.magnitude,
              outsideCount: outside.length,
              names,
              seats,
              avatarSizePx,
              avatarBound,
              rowToneByName,
              omitCardFor:
                evaKerbalName !== undefined && !evaRowHasBoundContent
                  ? evaKerbalName
                  : undefined,
              suppressNameFor: evaRowHasBoundContent
                ? evaKerbalName
                : undefined,
            })}
          </div>
          {outside.length > 0 && <EvaCrewList kerbals={outside} />}
        </Section>
      }
    />
  );
}
