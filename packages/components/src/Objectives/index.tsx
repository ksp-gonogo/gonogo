import type { ComponentProps } from "@ksp-gonogo/core";
import {
  AugmentSlot,
  registerAugment,
  registerComponent,
  useTelemetry,
} from "@ksp-gonogo/core";
import { SettingKind, stillTrue } from "@ksp-gonogo/sitrep-sdk";
import { AutoEmptyState, EmptyState, Panel, Section } from "@ksp-gonogo/ui-kit";
import { noCareerLabel } from "../shared/noCareerLabel";
import {
  ContractsObjectiveSource,
  contractsTopics,
} from "./ContractsObjectiveSource";
import { ObjectivesSection } from "./ObjectivesSection";
import type { ObjectiveSourceContext, ObjectivesConfig } from "./types";

export { contractObjectives } from "./ContractsObjectiveSource";
export type {
  ObjectiveItem,
  ObjectiveSection,
  ObjectiveSourceContext,
  ObjectiveState,
} from "./types";

// A stable reference, so a re-render does not churn the mounted augments.
const OBJECTIVES_SLOT: ObjectiveSourceContext = { Section: ObjectivesSection };

/**
 * Objectives is a pure frame: a Panel and one `objectives.source` slot, with all content arriving through augments.
 * The built-in source is active-contract parameters, and any Uplink source binds the same way.
 */
function ObjectivesComponent(_: Readonly<ComponentProps<ObjectivesConfig>>) {
  // Before the career record has arrived there is nothing to say about contracts, so the empty frame must not claim there are none.
  const heardNothing = useTelemetry("career.status").state === "pending";
  // A save with no contracts has no career record to wait for, so the frame says that instead.
  const noContracts = noCareerLabel(
    stillTrue(useTelemetry("career.mode"), undefined)?.mode,
    "contracts",
  );
  return (
    <Panel
      panelTitle="OBJECTIVES"
      sections={
        <Section full>
          <AutoEmptyState
            gap="section"
            fallback={
              <EmptyState role="status">
                {noContracts ??
                  (heardNothing
                    ? "Awaiting contract data"
                    : "No active objectives")}
              </EmptyState>
            }
          >
            <AugmentSlot name="objectives.source" props={OBJECTIVES_SLOT} />
          </AutoEmptyState>
        </Section>
      }
    />
  );
}

// gonogo:augment-reads objectives-contracts career.status career.mode career.contractEvent spaceCenter.scene commandCentre.roster trackingStation.catalog
registerComponent<ObjectivesConfig>({
  id: "objectives",
  name: "Objectives",
  description: "The goals you are working towards, with an alarm on each.",
  tags: ["contracts", "career"],
  defaultSize: { w: 6, h: 8 },
  minSize: { w: 6, h: 4 },
  component: ObjectivesComponent,
  augmentSlots: ["objectives.source"],
  channels: contractsTopics.channels,
  optionalChannels: contractsTopics.optionalChannels,
  fields: contractsTopics.fields,
  defaultConfig: {},
  actions: [],
  pushable: true,
});

// The show/hide setting merges into the host widget's settings panel.
registerAugment({
  id: "objectives-contracts",
  augments: "objectives.source",
  component: ContractsObjectiveSource,
  channels: [
    "career.status",
    "career.mode",
    "career.contractEvent",
    "spaceCenter.scene",
    "commandCentre.roster",
    "trackingStation.catalog",
  ],
  priority: 20,
  settings: [
    {
      key: "show",
      type: SettingKind.Bool,
      label: "Show contract objectives",
      default: true,
    },
  ],
});

export { ObjectivesComponent, ObjectivesSection };
