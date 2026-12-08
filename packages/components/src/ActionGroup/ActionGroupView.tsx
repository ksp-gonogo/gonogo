import type { ActionGroup, ComponentProps } from "@ksp-gonogo/core";
import { AugmentSlot, actionGroupIdOf } from "@ksp-gonogo/core";
import { BellIcon, Input, Panel, Placeholder } from "@ksp-gonogo/ui";
import {
  Button,
  Cluster,
  CommandedPaddle,
  getSizeBucket,
  IconButton,
  Inline,
  Notice,
  type ReckoningMarking,
  Section,
  STREAM_DOWN_TIP,
  Stack,
  Text,
  ToggleButton,
  Tooltip,
  Truncate,
  Unit,
} from "@ksp-gonogo/ui-kit";
import { type CSSProperties, useRef, useState } from "react";
import { useAlarmsLauncher } from "../shared/AlarmsLauncher";
import type { ActionGroupConfig } from "./config";
import { heldCaption } from "./groupState";
import type { ActionGroupSlotContext } from "./slots";
import { UNAVAILABLE_TITLES } from "./toggleAvailability";
import { useGroupToggle } from "./useGroupToggle";

/* Sized by the name, so a name that does not fit beside the switch puts the switch on the next line before it is truncated */
const NAME_SLOT_STYLE: CSSProperties = {
  position: "relative",
  display: "flex",
  flex: "1 1 auto",
  minWidth: 0,
};

/* Hung from the name's top and drawn over what follows, since the field is taller than the name */
const NAME_FIELD_STYLE: CSSProperties = {
  position: "absolute",
  insetInline: 0,
  top: 0,
  zIndex: "var(--z-sticky)",
};

export interface ActionGroupViewProps
  extends Readonly<ComponentProps<ActionGroupConfig>> {
  group: ActionGroup | undefined;
  value: unknown;
  /** The value is the last one received while its reading is withheld; it is drawn marked held, and a press sends the explicit opposite of it. */
  valueHeld: boolean;
  /** The value is the last one received, its updates running late; it is drawn marked held. */
  valueLate: boolean;
  /** A current payload named this group and could not say whether it is engaged. */
  stateUnreadable: boolean;
}

export function ActionGroupView({
  config,
  onConfigChange,
  w,
  h,
  group,
  value,
  valueHeld,
  valueLate,
  stateUnreadable,
}: ActionGroupViewProps) {
  const currentLabel = config?.label ?? group?.name ?? "";

  const openAlarms = useAlarmsLauncher();
  const held = heldCaption({ value, valueHeld, valueLate });
  const {
    stateLabel,
    unavailableReason,
    unreadTip,
    capabilityWarning,
    streamDown,
    button,
    setCommands,
    oneShot,
  } = useGroupToggle({
    group,
    value,
    valueHeld,
    stateUnreadable,
    label: currentLabel,
    marking: held === null ? null : { kind: "held", caption: held },
  });

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  if (!group) {
    return (
      <Panel
        panelTitle="ACTION GROUP"
        sections={
          <Section full>
            <Placeholder>No action group configured</Placeholder>
          </Section>
        }
      />
    );
  }

  const slotContext: ActionGroupSlotContext = {
    groupId: group.name,
    label: currentLabel,
    value,
    stateLabel,
    held: valueLate || (valueHeld && value != null) ? "held" : undefined,
  };

  const unavailableTitle = unavailableReason
    ? UNAVAILABLE_TITLES[unavailableReason]
    : undefined;
  const cols = w ?? 6;
  const showOfficialName = cols >= 5;
  // The tiny header has no room for the bell; it stays reachable from the alarms menu.
  const showBell = getSizeBucket(w, h) !== "tiny" && Boolean(openAlarms);

  const startEditing = () => {
    setDraft(currentLabel);
    setEditing(true);
    requestAnimationFrame(() => inputRef.current?.select());
  };

  const commitEdit = () => {
    if (editing && onConfigChange) {
      onConfigChange({
        ...config,
        // Not `group.name`, which would re-point a custom group at a singleton sharing its name.
        actionGroupId: actionGroupIdOf(group),
        label: draft || undefined,
      });
    }
    setEditing(false);
  };

  const cancelEdit = () => {
    setEditing(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") commitEdit();
    if (e.key === "Escape") cancelEdit();
  };

  return (
    // The group's name is a control, so it cannot go inside the title's heading.
    <Panel
      panelTitle="ACTION GROUP"
      compactTitle={["ACTIONS", "AG"]}
      panelAside={
        showBell && group.toggle ? (
          <Tooltip text={`Set alarm to fire ${currentLabel}`}>
            <IconButton
              type="button"
              aria-label={`Set alarm to fire ${currentLabel}`}
              onClick={(e) => {
                e.stopPropagation();
                if (!group.toggle || !openAlarms) return;
                openAlarms({
                  name: `Fire ${currentLabel}`,
                  action: group.toggle,
                });
              }}
            >
              <BellIcon />
            </IconButton>
          </Tooltip>
        ) : undefined
      }
      panelBadges={
        unavailableReason && getSizeBucket(w, h) !== "tiny"
          ? [
              {
                id: "unavailable",
                label: unavailableReason,
                tone: "warn",
                title: unavailableTitle,
              },
            ]
          : undefined
      }
      sections={[
        <Section key="control" full>
          <Cluster justify="between" align="center" wrap>
            {/* The name keeps its own box while it is edited, with the field laid over it, so nothing beside or below moves */}
            <div style={NAME_SLOT_STYLE}>
              <Tooltip text="Click to rename">
                <Button
                  variant="text"
                  type="button"
                  onClick={startEditing}
                  aria-label={`Rename ${currentLabel}`}
                  style={{
                    flex: 1,
                    minWidth: 0,
                    cursor: "text",
                    visibility: editing ? "hidden" : undefined,
                  }}
                >
                  <Inline style={{ minWidth: 0, alignItems: "baseline" }}>
                    <Truncate
                      style={{
                        fontWeight: "var(--font-weight-semibold)",
                        letterSpacing: "calc(0.05em * var(--tracking-scale))",
                      }}
                    >
                      {currentLabel}
                    </Truncate>
                    {showOfficialName &&
                      config?.label &&
                      config.label !== group.name && (
                        <Text level="faint" size="xs">
                          {group.name}
                        </Text>
                      )}
                  </Inline>
                </Button>
              </Tooltip>
              {editing && (
                <Stack style={NAME_FIELD_STYLE}>
                  <Input
                    ref={inputRef}
                    aria-label="Action group name"
                    value={draft}
                    autoFocus
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={commitEdit}
                    onKeyDown={handleKeyDown}
                    onClick={(e) => e.stopPropagation()}
                  />
                </Stack>
              )}
            </div>
            {setCommands ? (
              <CommandedPaddle
                control={button}
                on={setCommands.on}
                off={setCommands.off}
                tip={unavailableReason ?? unreadTip ?? `Toggle ${currentLabel}`}
                aria-label={`Toggle ${currentLabel}`}
              />
            ) : oneShot ? (
              <Button
                command={button}
                size="sm"
                tip={unavailableReason ?? `Toggle ${currentLabel}`}
                aria-label={`Toggle ${currentLabel}`}
              >
                {stateLabel}
              </Button>
            ) : (
              <ToggleButton
                command={button}
                size="sm"
                tip={unavailableReason ?? unreadTip ?? `Toggle ${currentLabel}`}
                aria-label={`Toggle ${currentLabel}`}
              />
            )}
          </Cluster>
          {capabilityWarning && getSizeBucket(w, h) !== "tiny" && (
            <Tooltip text={capabilityWarning.reason}>
              <Notice>
                <span>
                  {capabilityWarning.age === undefined ? (
                    capabilityWarning.name
                  ) : (
                    <>
                      {`${capabilityWarning.name}, last known `}
                      <Unit value={capabilityWarning.age} />
                      {" ago"}
                    </>
                  )}
                </span>
              </Notice>
            </Tooltip>
          )}
        </Section>,
        <AugmentSlot
          key="subsystem"
          name="action-group.subsystem"
          props={slotContext}
        />,
      ]}
    />
  );
}
