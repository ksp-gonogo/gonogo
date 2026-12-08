import type { ComponentProps } from "@ksp-gonogo/core";
import {
  Notice,
  Panel,
  Section,
  Stack,
  Tabs,
  Text,
  useElementSize,
} from "@ksp-gonogo/ui-kit";
import { ArmedTriggersList } from "./ArmedTriggersList";
import { BurnWindowsSection } from "./BurnWindowsSection";
import { ConformanceSection } from "./ConformanceSection";
import { ManeuverNodeList } from "./ManeuverNodeList";
import { useNewManeuver } from "./NewManeuver";
import { type ManeuverPlannerConfig, usesBodyTransfer } from "./presets";
import { TransferCheck } from "./TransferCheck";
import { usePlannerTab } from "./usePlannerTab";

export function ManeuverPlannerComponent({
  id,
  config,
}: Readonly<ComponentProps<ManeuverPlannerConfig>>) {
  const [tab, setTab] = usePlannerTab(id);
  const {
    adding,
    armedTriggers,
    availableDeltaV,
    body,
    clearAllCommand,
    completedNodes,
    currentUT,
    handleEdit,
    inputs,
    nodeError,
    nodes,
    nowUtSeconds,
    nudgeCommand,
    plan,
    planAwaited,
    planCurrency,
    refBody,
    removeCommand,
    removeUnavailable,
    removing,
    telemetry,
    triggerService,
    triggersBlockedReason,
    watches,
    block,
  } = useNewManeuver(config);
  const caption = refBody !== undefined && (
    <Section key="body" full>
      <Text
        level="muted"
        style={REF_BODY_CAPTION_STYLE}
        data-ref-body-caption=""
      >
        {refBody}
      </Text>
    </Section>
  );
  const nodeSection = (
    <Section key="nodes" title="Planned nodes">
      <ManeuverNodeList
        nodes={nodes}
        awaiting={planAwaited}
        adding={adding}
        completedNodes={completedNodes}
        currentUT={currentUT}
        availableDv={availableDeltaV}
        thrust={telemetry.thrustLatch}
        from={planCurrency}
        removeCommand={removeCommand}
        removeUnavailable={removeUnavailable}
        onEdit={handleEdit}
        clearAllCommand={clearAllCommand}
        clearAllUnavailable={removing ? "A node is being removed" : null}
      />
      {usesBodyTransfer(inputs.preset) && inputs.transferBody !== "" && (
        <TransferCheck
          nodes={nodes}
          target={inputs.transferBody}
          nudgeCommand={nudgeCommand}
        />
      )}
      {/* Mounted while empty, so a trigger listed later, a fired one that went wrong included, is announced. */}
      <div role="status" aria-live="polite" aria-atomic="false">
        {armedTriggers.length > 0 && (
          <Section title="Armed triggers" gap="related">
            <ArmedTriggersList
              triggers={armedTriggers}
              onCancel={(id) => triggerService.cancel(id)}
              disabledReason={triggersBlockedReason}
            />
          </Section>
        )}
      </div>
    </Section>
  );
  const windows = (
    <BurnWindowsSection
      key="windows"
      nodes={nodes}
      currentUT={nowUtSeconds}
      from={planCurrency}
    />
  );
  // What was flown against what was planned: the retrospective on the nodes above.
  const conformance = (
    <ConformanceSection
      key="conformance"
      maxPlotHeight="16rem"
      nodes={nodes}
      awaiting={planAwaited}
      watches={watches}
      telemetry={telemetry}
      from={planCurrency}
    />
  );
  /*
   * The plan reads top to bottom in one block, and the flight plan (nodes, burn
   * windows, conformance) beside it where there is room: Tabs lays the two out
   * side by side from two columns' width and as a strip with one panel below.
   */
  /*
   * Side by side needs room in height as well as width: the flight plan column
   * stacks the planned nodes over their burn windows, which a wide, short tile
   * cannot hold. Below this height the two views are tabs, one panel at a time.
   * Unmeasured counts as short, like the width does.
   */
  const { ref: tile, size } = useElementSize<HTMLDivElement>({ w: 0, h: 0 });
  const tall = size.h >= SIDE_BY_SIDE_MIN_HEIGHT;
  const flightPlan = (
    <Stack key="flight" style={FLIGHT_COLUMN_STYLE}>
      {nodeSection}
      {windows}
      {nodes.length > 0 && conformance}
      {/* Last in the column, so a refused removal or edit moves nothing above it. */}
      {nodeError && <Notice tone="warn">{nodeError}</Notice>}
    </Stack>
  );
  return (
    <div ref={tile} style={TILE_STYLE}>
      <Panel
        panelTitle="MANEUVER PLANNER"
        sectionMinWidth="100%"
        sections={[
          caption,
          <Tabs
            key="tabs"
            aria-label="Maneuver planner views"
            expandWhenRoomy={tall}
            activeId={tab}
            onChange={setTab}
            tabs={[
              { id: "plan", label: "New maneuver", content: block },
              { id: "flight", label: "Flight plan", content: flightPlan },
            ]}
          />,
        ]}
      />
    </div>
  );
}

/** The tile height, in CSS pixels, from which the plan and the flight plan may sit side by side: the flight plan column's node and three instants with room to spare. */
const SIDE_BY_SIDE_MIN_HEIGHT = 520;

const TILE_STYLE = { height: "100%", minHeight: 0 } as const;

const FLIGHT_COLUMN_STYLE = { gap: "var(--gap-panel-sections)" } as const;

const REF_BODY_CAPTION_STYLE = {
  fontSize: "var(--font-size-caption)",
} as const;
