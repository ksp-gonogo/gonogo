import type { ComponentProps } from "@ksp-gonogo/core";
import {
  registerComponent,
  useActionGroupFrom,
  useTelemetry,
} from "@ksp-gonogo/core";
import { stillTrue } from "@ksp-gonogo/sitrep-sdk";
import { Panel } from "@ksp-gonogo/ui";
import {
  Cluster,
  Inline,
  Section,
  Text,
  ToggleButton,
} from "@ksp-gonogo/ui-kit";
import {
  groupStateOf,
  heldPressCaption,
} from "../../src/ActionGroup/groupState";
import { useGroupToggle } from "../../src/ActionGroup/useGroupToggle";

interface Config {
  actionGroupId?: string;
  label?: string;
}

/** The Action Group widget as it drew its control before the paddle: one `ToggleButton` that inverts the last state it was asked for. */
function LegacyActionGroup({ config }: Readonly<ComponentProps<Config>>) {
  const controlReading = useTelemetry("vessel.control");
  const group = useActionGroupFrom(
    stillTrue(controlReading, undefined),
    config?.actionGroupId,
  );
  const { value, valueHeld, valueLate, stateUnreadable } = groupStateOf(
    group,
    controlReading,
  );
  const label = config?.label ?? group?.name ?? "";
  const heldCaption = heldPressCaption({ value, valueHeld, valueLate });
  const { button, unavailableReason, unreadTip } = useGroupToggle({
    group,
    value,
    valueHeld,
    stateUnreadable,
    label,
    marking:
      heldCaption === null ? null : { kind: "held", caption: heldCaption },
  });
  return (
    <Panel
      panelTitle="ACTION GROUP"
      compactTitle={["ACTIONS", "AG"]}
      sections={[
        <Section key="control" full>
          <Cluster justify="between" align="start" wrap>
            <Text>{label}</Text>
            <Inline>
              <ToggleButton
                command={button}
                size="sm"
                tip={unavailableReason ?? unreadTip ?? `Toggle ${label}`}
                aria-label={`Toggle ${label}`}
              />
            </Inline>
          </Cluster>
        </Section>,
      ]}
    />
  );
}

registerComponent<Config>({
  id: "action-group-button",
  name: "Action Group (button, probe only)",
  description:
    "A render harness plant: the Action Group with its old single button.",
  tags: ["control", "telemetry"],
  defaultSize: { w: 6, h: 6 },
  minSize: { w: 5, h: 4 },
  component: LegacyActionGroup,
  channels: ["vessel.control"],
  defaultConfig: { actionGroupId: "Light" },
});
