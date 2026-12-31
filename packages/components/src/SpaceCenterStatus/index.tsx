import type { ComponentProps } from "@ksp-gonogo/core";
import {
  defineTopicManifest,
  registerComponent,
  useGameContext,
  useTelemetry,
} from "@ksp-gonogo/core";
import { useCommand } from "@ksp-gonogo/sitrep-client";
import { readingOf, stillTrue, value } from "@ksp-gonogo/sitrep-sdk";
import { useContributions } from "@ksp-gonogo/ui-kit";
import { standingText } from "../LaunchDirector/pads";
import { magnitudeOf } from "../shared/magnitude";
import { facilityLevelsFrom } from "./facilities";
import "./facilitiesContribution";
import { SpaceCenterStatusView } from "./SpaceCenterStatusView";
import read from "./space-center-status.declarations.g";
import { type Pad, usePad } from "./usePad";
import { useSpaceCenterEssentials } from "./useSpaceCenterEssentials";

const topics = defineTopicManifest({
  channels: [
    "career.status",
    "career.facilities",
    "spaceCenter.launchSites",
    "spaceCenter.scene",
    "spaceCenter.state",
  ],
  optionalChannels: read.optionalChannels,
  fields: [
    "career.facilities.facilities",
    "career.status.balances.funds",
    "spaceCenter.launchSites.standingVehicles",
    "spaceCenter.scene.launchSite",
    "spaceCenter.state.padOccupied",
    "spaceCenter.state.padVesselTitle",
  ],
});

type SpaceCenterStatusConfig = Record<string, never>;

function SpaceCenterStatusComponent({
  w,
  h,
}: Readonly<ComponentProps<SpaceCenterStatusConfig>>) {
  const careerReading = useTelemetry("career.status");
  const heldOrCurrentFunds = magnitudeOf(
    stillTrue(careerReading, undefined)?.balances?.funds,
  );
  const careerFunds =
    careerReading.state === "observed" ? heldOrCurrentFunds : null;
  const fundsHeld = careerReading.state === "held";
  // "Held" only when a balance actually arrived and is being refused.
  const heldFunds = fundsHeld && heldOrCurrentFunds !== null;
  // The balance on screen, marked by Unit while held; affordability reads only the current `careerFunds`.
  const fundsReading = readingOf(careerReading, () =>
    // The game's own readout drops the fraction.
    heldOrCurrentFunds === null
      ? undefined
      : value("funds", Math.trunc(heldOrCurrentFunds)),
  );
  const { chargesFunds } = useGameContext();
  const sceneReading = useTelemetry("spaceCenter.scene");
  // The site changes only when a vessel launches from it, so the last one reported is still the answer.
  const launchSite = stillTrue(sceneReading, undefined)?.launchSite;
  const pad = usePad();
  const upgradeCmd = useCommand("career.facility.upgrade");
  // The gate's own refusal outranks any affordability verdict; a career mod may queue a tier and bill it as it builds, so a shortfall slows it rather than blocking it, and `undetermined` is not a block.
  const upgradeBlocked = upgradeCmd.gate?.blocked === true;

  // Whichever contribution won the slot; the widget's own reading sits at the band every other contributor outranks.
  const facilities = facilityLevelsFrom(
    useContributions("space-center-status.facilities"),
  );

  // Announced through aria-live, so "No vehicle on pad" must never be reached from two absences.
  const padLine = describePad(pad, launchSite);

  return (
    <SpaceCenterStatusView
      w={w}
      h={h}
      careerFunds={careerFunds}
      heldFunds={heldFunds}
      fundsReading={fundsReading}
      chargesFunds={chargesFunds}
      padLine={padLine}
      facilities={facilities}
      upgradeBlocked={upgradeBlocked}
      upgradeCmd={upgradeCmd}
    />
  );
}

function describePad(
  { taken, vesselTitle, standing }: Pad,
  launchSite: string | null | undefined,
): string {
  if (taken === undefined || taken === null) return "Pad state unknown";
  if (standing.length > 0) return standingText(standing);
  if (taken) {
    if (vesselTitle) return `On pad: ${vesselTitle}`;
    return "Vehicle on pad";
  }
  if (launchSite) return `Last site: ${launchSite}`;
  return "No vehicle on pad";
}

registerComponent<SpaceCenterStatusConfig>({
  id: "space-center-status",
  name: "Space Center Status",
  description: "Space Center building levels and upgrades.",
  tags: ["career", "kc"],
  defaultSize: { w: 6, h: 7 },
  // A real balance does not fit two columns, and the pad word needs a fourth row under it.
  // At four rows the facility grid's empty state sits under the scroll edge's fade.
  minSize: { w: 5, h: 5 },
  component: SpaceCenterStatusComponent,
  tiny: {
    title: "KSC",
    useEssentials: useSpaceCenterEssentials,
  },
  channels: topics.channels,
  ...read,
  fields: topics.fields,
  defaultConfig: {},
  actions: [],
  augmentSlots: ["space-center-status.sections"],
  contributionSlots: ["space-center-status.facilities"],
  pushable: true,
});

export { FACILITY_ORDINAL_KEYS, parseFacilityLevels } from "./facilities";
export { SpaceCenterStatusComponent };
