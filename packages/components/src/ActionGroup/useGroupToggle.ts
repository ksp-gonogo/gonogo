import type { ActionGroup } from "@ksp-gonogo/core";
import {
  buildSetArgs,
  buildToggleArgs,
  TOGGLE_INVALID,
  toggleCommandFor,
  useActionInput,
  useTelemetry,
} from "@ksp-gonogo/core";
import { useCommand } from "@ksp-gonogo/sitrep-client";
import {
  type BoundControlCommand,
  type CommandButtonHandle,
  type CommandControlState,
  type ReckoningMarking,
  STREAM_DOWN_TIP,
  useCommandControl,
} from "@ksp-gonogo/ui-kit";
import { useRef } from "react";
import {
  type CapabilityWarning,
  useCommandCapabilityWarning,
} from "../shared/commandCapability";
import { showsToggle } from "../shared/showsToggle";
import type { ActionGroupActions } from "./config";
import {
  STAGE_WORD,
  stateLabelOf,
  UNAVAILABLE_TITLES,
  type UnavailableReason,
  unavailableReasonOf,
} from "./toggleAvailability";

/** The on or off state a toggle's args set, or undefined for args that set none. */
function askedStateOf(args: unknown): boolean | undefined {
  if (args === null || typeof args !== "object") return undefined;
  const asked =
    "state" in args ? args.state : "enabled" in args ? args.enabled : undefined;
  return typeof asked === "boolean" ? asked : undefined;
}

export interface GroupToggleInput {
  group: ActionGroup | undefined;
  value: unknown;
  /** The state is the last one received while its reading is withheld: drawn held, and a press sends the explicit opposite of it. */
  valueHeld: boolean;
  /** A current payload named this group and could not say whether it is engaged. */
  stateUnreadable: boolean;
  /** The name the command is sent under and the button is labelled with. */
  label: string;
  /** The mark the group's own reading wears when it is held or late, which the button shows beside its own. */
  marking?: ReckoningMarking | null;
}

export interface GroupToggle {
  isOn: boolean;
  stateLabel: string;
  /** Whether a press does anything: `buildToggleArgs` would refuse it otherwise. */
  canToggle: boolean;
  /** Why the toggle cannot be pressed while the group's state has not been read, as its tip; null once it has, or when another reason applies. */
  unreadTip: string | null;
  unavailableReason: UnavailableReason | null;
  /** What the craft lacks that this group's command needs, from its last control reading; the press still sends. */
  capabilityWarning: CapabilityWarning | null;
  /** The stream to the mod is down, so the press sends nothing. */
  streamDown: boolean;
  press: () => void;
  /**
   * `sent` while the mod has not yet answered the latest press from here,
   * `held` while a command for this group from anyone at the command centre
   * waits at a relay, `modelled` while one is predicted to have reached the
   * craft and its reply is on its way back, else null.
   */
  confirmation: "sent" | "held" | "modelled" | null;
  /** The control that draws and presses the toggle: hand it to a {@link Button} as its `controller`. */
  button: CommandControlState;
  /** The group's toggle command, for the button it draws through. */
  handle: CommandButtonHandle;
  /** The command that sets the group on and the one that sets it off, for a paddle whose sides each send their own value; null for a group with no on or off, such as Stage. */
  setCommands: {
    on: BoundControlCommand;
    off: BoundControlCommand;
  } | null;
  /** The group has a command but no on or off, so a press fires it once (Stage), drawn as a plain button that shows no state. */
  oneShot: boolean;
  /** The command a one-shot group's press sends, for a tiny form drawing its own button; null for a group with an on and off. */
  oneShotCommand: BoundControlCommand | null;
  /** The word the button shows: `SENT` until the mod answers the press, else the state. */
  buttonWord: string;
  /** Every word the button can show, which it is sized to hold so it keeps its size as the word changes. */
  buttonWords: readonly string[];
  /** What the press is waiting on, as a sentence for the tooltip and for a screen reader; null when nothing is outstanding. */
  confirmationSentence: string | null;
}

/**
 * The group's delay-aware toggle command and its serial and keyboard binding,
 * shared by the full body and the tiny form so the button and its inputs behave
 * the same at every size.
 */
export function useGroupToggle({
  group,
  value,
  valueHeld,
  stateUnreadable,
  label,
  marking = null,
}: GroupToggleInput): GroupToggle {
  // Paused and no-signal are claims about now, so neither is answered from a held reading.
  const warpReading = useTelemetry("time.warp");
  const isPaused =
    warpReading.state === "observed" ? warpReading.value.paused : undefined;
  const linkReading = useTelemetry("comms.link");
  const commConnected =
    linkReading.state === "observed"
      ? (linkReading.value.connected ?? undefined)
      : undefined;

  const toggleCommand = group ? toggleCommandFor(group) : null;
  // A held reading is the state from before the blackout, so it confirms nothing.
  const toggleCmd = useCommand(toggleCommand ?? "", {
    confirmedBy: (args) => !valueHeld && showsToggle(args, value),
  });
  const capabilityWarning = useCommandCapabilityWarning(toggleCommand);

  // A held reading with no value for this group has nothing to send the opposite of.
  const unreadable = stateUnreadable || (valueHeld && value == null);

  const setArgsOn = group ? buildSetArgs(group, true) : TOGGLE_INVALID;
  const setArgsOff = group ? buildSetArgs(group, false) : TOGGLE_INVALID;
  // A group with a command but no on or off (Stage) fires once on each press, so it needs no state to send.
  const oneShot =
    Boolean(group?.toggle) &&
    (setArgsOn === TOGGLE_INVALID || setArgsOff === TOGGLE_INVALID);
  const sendLabel = oneShot ? STAGE_WORD : `Toggle ${label}`;
  const setCommands =
    group?.toggle && !oneShot
      ? {
          on: toggleCmd.with(setArgsOn, { label: sendLabel }),
          off: toggleCmd.with(setArgsOff, { label: sendLabel }),
        }
      : null;
  // A press that `buildToggleArgs` would refuse is not offered: with no state to invert, an enabled button would do nothing. A held state is one to invert: the command sets the explicit opposite.
  const pressable =
    Boolean(group?.toggle) &&
    !toggleCmd.streamDown &&
    (oneShot || !unreadable) &&
    buildToggleArgs(group as ActionGroup, value) !== TOGGLE_INVALID;
  const unavailableReason = group
    ? unavailableReasonOf({
        stateUnreadable: unreadable,
        isPaused,
        commConnected,
        provenance: group.provenance,
      })
    : null;
  // A group whose state has not arrived names no reason of its own: the control says so in the words every toggle uses.
  const unread =
    !oneShot &&
    Boolean(group?.toggle) &&
    !toggleCmd.streamDown &&
    !unreadable &&
    value == null &&
    unavailableReason === null;
  // A group nothing can press names why: the known reason, else that it has no action to invert.
  const cannotToggleBecause =
    pressable || unread
      ? null
      : toggleCmd.streamDown
        ? STREAM_DOWN_TIP
        : ((unavailableReason ? UNAVAILABLE_TITLES[unavailableReason] : null) ??
          (group?.toggle
            ? "The group's state cannot be inverted"
            : "No toggle is configured for this group"));
  // The state the latest press asked for, which is what a bound device is told the control now shows.
  const askedRef = useRef<boolean | undefined>(undefined);
  const readState =
    typeof value === "boolean" || typeof value === "number" ? value : null;
  // Stage takes no args, sent as null as `buildToggleArgs` gives them.
  const oneShotCommand = oneShot
    ? toggleCmd.with(null, { label: sendLabel })
    : null;
  const button = useCommandControl({
    command: oneShotCommand ?? toggleCmd.with(undefined, { label: sendLabel }),
    unavailable: oneShot ? cannotToggleBecause : null,
    toggle: oneShot
      ? undefined
      : {
          state: readState,
          name: label,
          word: (shown) => stateLabelOf(shown),
          words: ["ON", "OFF", stateLabelOf(readState)],
          // Every action group shares one command, so a row is this group's by the label it was sent under.
          rows: (row) =>
            toggleCommand === "vessel.control.setActionGroup"
              ? row.label === sendLabel
              : true,
          args: (base) => {
            if (!group?.toggle || !toggleCommand) return undefined;
            const args = buildToggleArgs(group, base);
            if (args === TOGGLE_INVALID) return undefined;
            askedRef.current = askedStateOf(args);
            return args;
          },
          unavailable: cannotToggleBecause,
          marking,
        },
  });
  const view = button.toggleView;
  const shown = view?.shown ?? value;
  const press = () => button.press(false);

  useActionInput<ActionGroupActions>({
    toggle: (payload) => {
      if (!group) return undefined;
      // Press edge only, so one tap is one toggle.
      if (payload.kind === "button" && payload.value !== true) return undefined;
      askedRef.current = undefined;
      press();
      return askedRef.current === undefined
        ? undefined
        : { [group.name]: askedRef.current };
    },
  });

  const confirmation = view?.confirmation ?? null;

  return {
    // Some groups, Stage among them, report a number rather than a boolean.
    isOn: typeof shown === "number" ? shown > 0 : shown === true,
    stateLabel: stateLabelOf(shown),
    buttonWord: view?.word ?? stateLabelOf(shown),
    buttonWords: view?.reserve ?? ["ON", "OFF", stateLabelOf(shown)],
    confirmationSentence: view?.sentence ?? null,
    button,
    handle: toggleCmd,
    setCommands,
    oneShot,
    oneShotCommand,
    canToggle: !button.isBlocked && !unread,
    unreadTip: unread ? (view?.unavailable ?? null) : null,
    unavailableReason,
    capabilityWarning,
    streamDown: toggleCmd.streamDown,
    press,
    confirmation,
  };
}
