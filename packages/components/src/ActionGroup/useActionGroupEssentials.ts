import type { ComponentProps } from "@ksp-gonogo/core";
import { useActionGroupFrom, useTelemetry } from "@ksp-gonogo/core";
import { stillTrue, type TinyEssential } from "@ksp-gonogo/sitrep-sdk";
import { STREAM_DOWN_TIP, useStatusContribution } from "@ksp-gonogo/ui-kit";
import type { ActionGroupConfig } from "./config";
import { groupStateOf, heldCaption } from "./groupState";
import { stagePressValue } from "./stagePressValue";
import { useGroupToggle } from "./useGroupToggle";

/**
 * The group's name over its toggle, bound to the same command and inputs as the
 * full body. A Stage tile reads `vessel.structure` here whatever the group, since
 * a hook cannot subscribe conditionally the way the body's Stage leg does.
 */
export function useActionGroupEssentials(
  props: Readonly<ComponentProps<ActionGroupConfig>>,
): readonly TinyEssential[] {
  const controlReading = useTelemetry("vessel.control");
  const structure = useTelemetry("vessel.structure");
  const group = useActionGroupFrom(
    stillTrue(controlReading, undefined),
    props.config?.actionGroupId,
  );
  const isStage = group?.index === undefined && group?.name === "Stage";
  const state = groupStateOf(group, controlReading);
  const label = props.config?.label ?? group?.name ?? "";
  const toggle = useGroupToggle({
    group,
    ...(isStage
      ? {
          ...state,
          value: stagePressValue(stillTrue(structure, undefined)?.currentStage),
          valueHeld: false,
          valueLate: false,
          stateUnreadable: false,
        }
      : state),
    label,
  });
  // The tile has no room for the body's badge, so the reason rides the header's status dot.
  useStatusContribution(
    toggle.unavailableReason !== null
      ? {
          id: "unavailable",
          severity: "warn",
          label: toggle.unavailableReason,
        }
      : null,
  );
  useStatusContribution(
    toggle.capabilityWarning
      ? {
          id: "capability",
          severity: "warn",
          label: toggle.capabilityWarning.name,
        }
      : null,
  );
  if (!group) return [{ label: "ACTION GROUP", word: "NONE" }];
  return [
    {
      label,
      control: {
        label: toggle.buttonWord,
        active: !toggle.oneShot && toggle.isOn,
        disabled: !toggle.canToggle,
        title: `Toggle ${label}`,
        held: isStage ? undefined : (heldCaption(state) ?? undefined),
        hint: toggle.streamDown
          ? STREAM_DOWN_TIP
          : (toggle.confirmationSentence ??
            toggle.unavailableReason ??
            undefined),
        ...(toggle.oneShot
          ? {
              command: toggle.handle.with(undefined, {
                label: `Toggle ${label}`,
              }),
            }
          : { onPress: toggle.press }),
        paddle: toggle.setCommands
          ? {
              ...toggle.setCommands,
              state:
                typeof state.value === "number"
                  ? state.value > 0
                  : typeof state.value === "boolean"
                    ? state.value
                    : null,
            }
          : undefined,
      },
    },
  ];
}
