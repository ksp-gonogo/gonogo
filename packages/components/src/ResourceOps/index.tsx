import type { ComponentProps } from "@ksp-gonogo/core";
import {
  defineTopicManifest,
  registerComponent,
  useActionInput,
} from "@ksp-gonogo/core";
import { useCommand } from "@ksp-gonogo/sitrep-client";
import {
  hasAnswered,
  stillTrue,
  transferResourceLabel,
  useTransferPick,
} from "@ksp-gonogo/sitrep-sdk";
import {
  EmptyState,
  FilterList,
  type FilterRow,
  LockScope,
  type LockSummary,
  Panel,
  ReadoutCaption,
  ResourceTransferPicker,
  Section,
  Text,
} from "@ksp-gonogo/ui-kit";
import { useCallback, useMemo, useState } from "react";
import { heldByLoad, isSilent } from "../shared/standing";
import { useResourceTransfer } from "../shared/useResourceTransfer";
import { ConverterCard } from "./ConverterCard";
import {
  type ResourceOpsActions,
  type ResourceOpsConfig,
  resourceOpsActions,
} from "./config";
import { DrillCard } from "./DrillCard";
import { ResourceOpsStats } from "./ResourceOpsStats";
import { converterResources, netElectricChargeDraw } from "./rates";
import read from "./resource-ops.declarations.g";
import { TransferCard } from "./TransferCard";

export type { ResourceOpsActions } from "./config";

const topics = defineTopicManifest({
  /*
   * Neither ISRU Topic is required: a save can have researched drills or
   * converters alone, and the widget shows the one it has. The craft's identity
   * is what the dashboard's no-vessel gate reads, since a gate reading a locked
   * Topic would lock the whole widget.
   */
  channels: ["vessel.identity"],
  fields: [
    "isru.drills.throughput",
    "isru.converters.converterName",
    "isru.converters.throughput",
    "isru.converters.shortfall",
  ],
  optionalChannels: read.optionalChannels,
});

/**
 * In-situ resource operations: every drill and every chemical converter on the
 * active vessel, at live rates.
 *
 * Renders one shape whichever ISRU backend the mod elected, and never reads a
 * provider's extension bag: that detail belongs to an augment in the provider's
 * own package. Filters are contributed search terms matched against `searchText`
 * baked from the shared fields alone, so the widget holds no taxonomy.
 *
 * Both channels are active-vessel scoped, so an empty list means this vessel has
 * no drills or converters. The header's location comes from `vessel.identity`
 * and `trackingStation.bodies` because the entries carry no vessel or body field.
 *
 * The hardware on a card is a fact and survives a held channel; what it is
 * doing (run state, rates, abundance) is withheld, with the header naming which
 * channel went.
 */

/** Shared so a confirmed-none does not hand a fresh identity to `useMemo` every frame. */
const EMPTY_LIST: never[] = [];

function locationLabel(
  vesselName: string | null | undefined,
  bodyName: string | null | undefined,
): string | undefined {
  if (!vesselName) return undefined;
  if (!bodyName) return vesselName;
  return `${vesselName} · ${bodyName}`;
}

type DrillsPart = {
  drillsReading?: ReturnType<typeof useDrills>;
  drillsLock?: LockSummary;
};
type ConvertersPart = {
  convertersReading?: ReturnType<typeof useConverters>;
  convertersLock?: LockSummary;
};

const useDrills = () => topics.useTelemetry("isru.drills");
const useConverters = () => topics.useTelemetry("isru.converters");

/*
 * Each ISRU Topic is read inside its own lock scope, so a save that has not
 * researched drills still shows its converters, and the other way round. A read
 * in the widget's own body would lock the whole widget.
 */
function ResourceOpsComponent(
  _props: Readonly<ComponentProps<ResourceOpsConfig>>,
) {
  return (
    <LockScope fallback={(lock) => <ConvertersApart drillsLock={lock} />}>
      <WithDrills />
    </LockScope>
  );
}

function WithDrills() {
  return <ConvertersApart drillsReading={useDrills()} />;
}

function ConvertersApart(drills: DrillsPart) {
  return (
    <LockScope
      fallback={(lock) => <ResourceOps {...drills} convertersLock={lock} />}
    >
      <WithConverters {...drills} />
    </LockScope>
  );
}

function WithConverters(drills: DrillsPart) {
  return <ResourceOps {...drills} convertersReading={useConverters()} />;
}

/* A reading is absent where its half of the widget is locked, and the lock is given in its place. */
function ResourceOps({
  drillsReading,
  drillsLock,
  convertersReading,
  convertersLock,
}: DrillsPart & ConvertersPart) {
  // Each channel carries its own currency: a held drill channel says nothing about the converters.
  const startCmd = useCommand("vessel.converter.start");
  const stopCmd = useCommand("vessel.converter.stop");
  const switchHandles = useMemo(
    () => ({ start: startCmd, stop: stopCmd }),
    [startCmd, stopCmd],
  );
  const transfer = useResourceTransfer();
  const pickState = useTransferPick();
  const { reset: resetPick } = pickState;
  const [picking, setPicking] = useState(false);
  const stopPicking = useCallback(() => setPicking(false), []);
  const onTransfer = useCallback(
    (resource: string) => {
      resetPick(resource);
      setPicking(true);
    },
    [resetPick],
  );
  const drillsHeld = drillsReading !== undefined && isSilent(drillsReading);
  const convertersHeld =
    convertersReading !== undefined && isSilent(convertersReading);
  const drillsLoading =
    drillsReading && heldByLoad(drillsReading) ? drillsReading : undefined;
  const convertersLoading =
    convertersReading && heldByLoad(convertersReading)
      ? convertersReading
      : undefined;

  const allDrills = useMemo(
    () =>
      drillsReading
        ? (stillTrue(drillsReading, EMPTY_LIST) ?? EMPTY_LIST)
        : EMPTY_LIST,
    [drillsReading],
  );
  const allConverters = useMemo(
    () =>
      convertersReading
        ? (stillTrue(convertersReading, EMPTY_LIST) ?? EMPTY_LIST)
        : EMPTY_LIST,
    [convertersReading],
  );
  const anything =
    allDrills.length + allConverters.length + transfer.running.length > 0;
  // "None on this vessel" is a claim about the craft, so it waits for both channels to have said so.
  const bothAnswered =
    (drillsReading === undefined || hasAnswered(drillsReading)) &&
    (convertersReading === undefined || hasAnswered(convertersReading));
  const locked = [
    drillsLock && { title: "Drills", lock: drillsLock },
    convertersLock && { title: "Converters", lock: convertersLock },
  ].filter((part) => part !== undefined);
  const lockedSections = locked.map(({ title, lock }) => (
    <Section key={title} full title={title}>
      <EmptyState>{lock.reason}</EmptyState>
      {lock.hint === undefined ? null : (
        <Text size="xs" level="muted">
          {lock.hint}
        </Text>
      )}
    </Section>
  ));
  const noneAboard =
    locked.length === 0
      ? "No drills or converters on this vessel"
      : drillsLock
        ? "No converters on this vessel"
        : "No drills on this vessel";

  // One "next" walks drills then converters, indexing the full order rather than the filtered subset.
  const total = allDrills.length + allConverters.length;
  const [highlighted, setHighlighted] = useState(0);
  const current = total > 0 ? highlighted % total : 0;

  useActionInput<ResourceOpsActions>({
    next: (payload) => {
      if (payload.kind === "button" && payload.value !== true) return undefined;
      if (total === 0) return undefined;

      const nextIndex = (current + 1) % total;
      setHighlighted(nextIndex);

      const entry =
        nextIndex < allDrills.length
          ? allDrills[nextIndex]
          : allConverters[nextIndex - allDrills.length];
      return { unit: entry?.partTitle ?? entry?.partId ?? "unknown" };
    },
  });

  // Withheld the moment either side of the sum stops being current.
  const activeCount = useMemo(() => {
    if (drillsHeld || convertersHeld) return undefined;
    return (
      allDrills.filter((d) => d.running === true).length +
      allConverters.filter((c) => c.running === true).length
    );
  }, [allDrills, allConverters, drillsHeld, convertersHeld]);
  const netEc = useMemo(
    () => netElectricChargeDraw(allConverters),
    [allConverters],
  );

  // A vessel's name and parent body change only on an event, so the last answer still holds.
  const identity = stillTrue(topics.useTelemetry("vessel.identity"), undefined);
  const systemBodies = stillTrue(
    topics.useTelemetry("trackingStation.bodies"),
    undefined,
  );
  const bodyName = useMemo(() => {
    if (identity?.parentBodyIndex == null) return undefined;
    return (systemBodies?.bodies ?? []).find(
      (b) => b.index === identity.parentBodyIndex,
    )?.name;
  }, [identity, systemBodies]);
  const location = locationLabel(identity?.name, bodyName);

  // `searchText` comes from the shared fields only, which contributed filter terms match against.
  const rows = useMemo<FilterRow[]>(() => {
    const drillRows = allDrills.map((drill, index) => ({
      id: drill.partId ?? `drill-${index}`,
      searchText: `${drill.partTitle ?? drill.partId ?? "Drill"} drill ${
        drill.resource ?? ""
      }`,
      node: (
        <DrillCard
          drill={drill}
          highlighted={index === current}
          held={drillsHeld}
          from={drillsLoading}
          switchHandles={switchHandles}
        />
      ),
    }));
    const converterRows = allConverters.map((converter, index) => ({
      id: converter.partId ?? `converter-${index}`,
      searchText: `${
        converter.partTitle ?? converter.partId ?? "Converter"
      } converter ${converterResources(converter)}`,
      node: (
        <ConverterCard
          converter={converter}
          highlighted={allDrills.length + index === current}
          held={convertersHeld}
          from={convertersLoading}
          switchHandles={switchHandles}
          transferable={converter.outputs
            .map((f) => f.resource)
            .filter(
              (name): name is string =>
                name != null && transfer.resources.includes(name),
            )}
          onTransfer={onTransfer}
        />
      ),
    }));
    const transferRows = transfer.running.map((job) => ({
      id: `transfer-${job.id}`,
      searchText: `${job.resource} transfer`,
      node: <TransferCard job={job} transfer={transfer} />,
    }));
    return [...transferRows, ...drillRows, ...converterRows];
  }, [
    transfer,
    onTransfer,
    allDrills,
    allConverters,
    current,
    drillsHeld,
    convertersHeld,
    drillsLoading,
    convertersLoading,
    switchHandles,
  ]);

  if (!anything) {
    return (
      <Panel
        panelTitle="RESOURCE OPS"
        compactTitle={["RES OPS", "RES"]}
        sections={[
          ...lockedSections,
          locked.length < 2 && (
            <Section key="empty" full>
              <EmptyState layout="fill">
                {bothAnswered ? noneAboard : "No ISRU data"}
              </EmptyState>
            </Section>
          ),
        ]}
      />
    );
  }

  return (
    <Panel
      panelTitle="RESOURCE OPS"
      compactTitle={["RES OPS", "RES"]}
      sections={[
        <Section key="summary" full>
          <ResourceOpsStats
            total={total}
            activeCount={activeCount}
            netEc={netEc}
            netEcHeld={convertersHeld}
            netEcFrom={convertersLoading}
            activeFrom={drillsLoading ?? convertersLoading}
            location={location}
          />
        </Section>,
        picking && (
          <Section key="transfer" full>
            <ReadoutCaption>
              Transfer {transferResourceLabel(pickState.pick.resource)}
            </ReadoutCaption>
            <ResourceTransferPicker
              transfer={transfer}
              state={pickState}
              form="list"
              onCancel={stopPicking}
              onStarted={stopPicking}
            />
          </Section>
        ),
        ...lockedSections,
        /* No `ScrollArea` here: Panel's body is already the scroller. */
        <Section key="processes" full>
          <FilterList
            rows={rows}
            emptyLabel="Nothing on this vessel matches the filter"
          />
        </Section>,
      ]}
    />
  );
}

registerComponent<ResourceOpsConfig>({
  id: "resource-ops",
  name: "Resource Ops",
  description:
    "Run your vessel's drills and converters and see what they produce.",
  tags: ["telemetry", "resources"],
  defaultSize: { w: 6, h: 8 },
  minSize: { w: 5, h: 5 },
  component: ResourceOpsComponent,
  channels: topics.channels,
  fields: topics.fields,
  ...read,
  defaultConfig: {},
  actions: resourceOpsActions,
  pushable: true,
});

export { ResourceOpsComponent };
