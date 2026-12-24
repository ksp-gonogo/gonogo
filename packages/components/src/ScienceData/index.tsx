import type { ComponentProps } from "@ksp-gonogo/core";
import {
  defineTopicManifest,
  registerComponent,
  useGameContext,
  useTelemetry,
} from "@ksp-gonogo/core";
import {
  useStream,
  useStreamStatus,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-client";
import {
  enumNameOf,
  readingOf,
  SITUATION_NAMES,
  type SituationName,
  type StreamStatusValue,
  stillTrue,
  type VesselIdentity,
} from "@ksp-gonogo/sitrep-sdk";
import { type TabDescriptor, Tabs } from "@ksp-gonogo/ui";
import { Panel, Section, Text, Unit } from "@ksp-gonogo/ui-kit";
import { useState } from "react";
import { currencyOf } from "../shared/currencyOf";
import { isSilent, loadMarking, standingValue } from "../shared/standing";
import { useBodyName } from "../shared/useBodyName";
import { AboardTab } from "./AboardTab";
import { ArchiveTab } from "./ArchiveTab";
import {
  groupArchiveByExperiment,
  parseArchive,
  parseExperimentBreakdown,
  parseExperiments,
} from "./parsers";
import read from "./science-data.declarations.g";
import { useKerbalHeld } from "./useKerbalHeld";

export type { ScienceDataAboardRowContext } from "@ksp-gonogo/sitrep-sdk";

const topics = defineTopicManifest({
  channels: ["trackingStation.bodies", "science.archive"],
  // The archive works with no vessel and in a sandbox save, so the vessel and career Topics it reads are optional.
  optionalChannels: read.optionalChannels,
  fields: [
    "vessel.identity.parentBodyIndex",
    "vessel.identity.situation",
    "vessel.surface.landedAt",
    "vessel.surface.biome",
    "science.experiments",
    "science.experimentBreakdown",
    "science.archive",
    "career.status.balances.science",
    "eva.crew.kerbals",
  ],
});

type ScienceDataConfig = Record<string, never>;

/** The stream statuses that are about the game or the connection to it, and not about a craft. */
const GAME_STATUSES: ReadonlySet<StreamStatusValue> = new Set([
  "disconnected",
  "no-game",
  "loading",
]);

function ScienceDataComponent({
  w,
}: Readonly<ComponentProps<ScienceDataConfig>>) {
  const [tab, setTab] = useState<"aboard" | "archive">("aboard");

  // Banked science and the Archive are career-wide and stay meaningful at the Space Center; only Aboard is vessel-scoped.
  const { inFlight, hasGameSignal, isCareerLike } = useGameContext();
  const noVessel = hasGameSignal && !inFlight;

  const identity = stillTrue(
    useStream<VesselIdentity>("vessel.identity"),
    undefined,
  );
  const body = useBodyName(identity?.parentBodyIndex) ?? undefined;
  const situation = enumNameOf<SituationName>(
    SITUATION_NAMES,
    identity?.situation,
  );
  // A flying vessel drifts between biomes, so a held locale is withheld and flagged rather than shown as current.
  const surfaceReading = useTelemetry("vessel.surface");
  const surface = standingValue(surfaceReading);
  const surfaceHeld = isSilent(surfaceReading);
  const landedAt = surface?.landedAt;
  // `biome` is populated in flight and in space; `landedAt` only on the surface.
  const liveBiome = surface?.biome;
  const situationLocale = liveBiome ?? landedAt ?? "";

  // The ledgers change only on events, so the last one received is still the ledger.
  const experimentsReading = useTelemetry("science.experiments");
  const breakdownReading = useTelemetry("science.experimentBreakdown");
  const experimentsRaw = stillTrue(experimentsReading, undefined);
  const breakdownRaw = stillTrue(breakdownReading, undefined);
  // The ledger still stands when held, but a held one is drawn marked: an event missed while the link was down changes it.
  const ledgerFrom = [experimentsReading, breakdownReading].map(currencyOf);
  const archiveRaw = stillTrue(useTelemetry("science.archive"), undefined);
  const breakdownStreamStatus = useStreamStatus(
    useTelemetryStoreOptional(),
    "science.experimentBreakdown",
  );

  // What a kerbal outside is holding stays held until they hand it over, so the last list received is still the list.
  const evaCrewReading = useTelemetry("eva.crew");
  const kerbalHeldRead = useKerbalHeld(
    stillTrue(evaCrewReading, undefined)?.kerbals ?? [],
  );

  const experiments = parseExperiments(experimentsRaw);
  const breakdown = parseExperimentBreakdown(breakdownRaw);
  const archive = parseArchive(archiveRaw);
  const sciCount = experiments ? experiments.length : undefined;
  // A non-mits provider leaves every `dataAmount` null, and that is no figure, not zero mits.
  const collected = experiments?.filter((e) => e.dataAmount !== null) ?? [];
  const sciDataAmount = collected.length
    ? collected.reduce((sum, e) => sum + (e.dataAmount ?? 0), 0)
    : undefined;

  // A balance moves only on events, and nothing here spends it, so the last one received is still shown.
  const careerReading = useTelemetry("career.status");
  const careerScience = readingOf(
    careerReading,
    (c) => c.balances?.science ?? undefined,
  );

  const archiveGroups = archive ? groupArchiveByExperiment(archive) : [];

  const cols = w ?? 8;
  const compact = cols < 6;

  const tabs: TabDescriptor[] = [
    {
      id: "aboard",
      label: "Aboard",
      disabled: noVessel,
      content: (
        <AboardTab
          body={body}
          situation={situation}
          situationLocale={situationLocale}
          localeHeld={surfaceHeld}
          localeMark={loadMarking(surfaceReading)}
          breakdown={breakdown}
          experiments={experiments}
          sciCount={sciCount}
          sciDataAmount={sciDataAmount}
          compact={compact}
          ledgerFrom={ledgerFrom}
          kerbalHeld={kerbalHeldRead.held}
          kerbalFrom={kerbalHeldRead.from}
        />
      ),
    },
    {
      id: "archive",
      label: "Archive",
      content: <ArchiveTab archive={archive} groups={archiveGroups} />,
    },
  ];

  // With no vessel there is no craft's link to grade, only whether the game is there to be read.
  const panelStatus =
    !noVessel || GAME_STATUSES.has(breakdownStreamStatus)
      ? breakdownStreamStatus
      : undefined;

  return (
    <Panel
      panelTitle="SCIENCE DATA"
      compactTitle={["SCI DATA", "SCI"]}
      panelStatus={panelStatus}
      /* The balance sits in the body, not the aside, which folds away at narrow widths. */
      sections={
        <Section full>
          {kerbalHeldRead.probes}
          {isCareerLike &&
            (careerScience.state === "observed" ||
              careerScience.state === "held") && (
              <Text size="sm">
                <Unit value={careerScience} decimals={0} /> SCI banked
              </Text>
            )}
          <Tabs
            tabs={tabs}
            activeId={noVessel && tab === "aboard" ? "archive" : tab}
            onChange={(id) => setTab(id as "aboard" | "archive")}
          />
        </Section>
      }
    />
  );
}

registerComponent<ScienceDataConfig>({
  id: "science-data",
  name: "Science Data",
  description: "Science aboard your vessel and in your career archive.",
  tags: ["telemetry", "science"],
  defaultSize: { w: 8, h: 10 },
  // Below five columns the Archive tab falls off the end of the strip.
  minSize: { w: 6, h: 4 },
  component: ScienceDataComponent,
  channels: topics.channels,
  ...read,
  fields: topics.fields,
  defaultConfig: {},
  actions: [],
  augmentSlots: ["science-data.aboard-row"],
  contributionSlots: ["science-data.archive-readouts"],
  pushable: true,
  // The career and Space Center topics it reads would keep it off the pilot's screen, but the Aboard tab is the one a crew uses in flight.
  seats: ["mission-control", "pilot"],
});

export { ScienceDataComponent };
