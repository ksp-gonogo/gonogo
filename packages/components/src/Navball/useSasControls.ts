import { useCommand } from "@ksp-gonogo/sitrep-client";
import type { TopicPayload } from "@ksp-gonogo/sitrep-sdk";
import {
  type ReckoningMarking,
  type ToggleState,
  useCommandControl,
} from "@ksp-gonogo/ui-kit";
import { showsToggle } from "../shared/showsToggle";
import { type SasMode, sasModeOrdinal } from "./sasModes";

/**
 * The SAS, RCS and precision control toggles and the SAS mode command, off the
 * last confirmed control state. `controlHeld` says that state is the last one
 * received while its reading is withheld, which confirms nothing a toggle sent.
 */
export function useSasControls(
  control: TopicPayload<"vessel.control"> | undefined,
  controlHeld = false,
  /** The SAS mode's three-letter token the SAS switch's name carries while SAS is on, or `""` when no mode is on the wire. */
  sasBadgeMode = "",
  /** The control reading's mark when the states shown are held rather than current. */
  readingMarking: ReckoningMarking | null = null,
  /** False while the vessel cannot be flown, which darkens every control. */
  controllable = true,
) {
  // Uncoerced: inverting an unread arm would be a blind guess, and an unread arm is not a confirmed OFF.
  const sasRaw = control?.sas;
  const rcsRaw = control?.rcs;
  const precisionRaw = control?.precisionControl;

  const confirmedBy = (shown: boolean | null | undefined) => (args: unknown) =>
    !controlHeld && showsToggle(args, shown);
  const sasCmd = useCommand("vessel.control.setSas", {
    confirmedBy: confirmedBy(sasRaw),
  });
  const rcsCmd = useCommand("vessel.control.setRcs", {
    confirmedBy: confirmedBy(rcsRaw),
  });
  const precisionCmd = useCommand("vessel.control.setPrecisionControl", {
    confirmedBy: confirmedBy(precisionRaw),
  });
  const sasModeCmd = useCommand("vessel.control.setSasMode");
  // A held state stays pressable: each side of a switch sends its own value, so none depends on the state shown.
  const marking = readingMarking;

  // Only turning SAS on is predicted to be refused, so a SAS that is already on is not advised against.
  const sasUnavailableReason =
    control?.sasAvailable === false && sasRaw !== true
      ? (control.sasUnavailableReason ?? "No SAS available")
      : null;

  const notControllable = controllable ? null : NOT_CONTROLLABLE;
  const sasAdvice =
    notControllable ??
    (sasUnavailableReason === null
      ? null
      : control?.sasUnavailableReason
        ? control.sasUnavailableReason.replace(/\.$/, "")
        : "the craft reports no SAS");
  const invert = (base: ToggleState) =>
    typeof base === "boolean" ? { enabled: !base } : undefined;
  const sasButton = useCommandControl({
    command: sasCmd.with(undefined, { label: "Toggle SAS" }),
    advise: sasAdvice,
    toggle: {
      state: sasRaw,
      name: "SAS",
      word: paddleWord,
      words: PADDLE_WORDS,
      args: invert,
      marking,
    },
  });
  const rcsButton = useCommandControl({
    command: rcsCmd.with(undefined, { label: "Toggle RCS" }),
    advise: notControllable,
    toggle: {
      state: rcsRaw,
      name: "RCS",
      word: paddleWord,
      words: PADDLE_WORDS,
      args: invert,
      marking,
    },
  });
  const precisionButton = useCommandControl({
    command: precisionCmd.with(undefined, {
      label: "Toggle precision control",
    }),
    advise: notControllable,
    toggle: {
      state: precisionRaw,
      name: "Precision",
      word: paddleWord,
      words: PADDLE_WORDS,
      args: invert,
      marking,
    },
  });
  const toggleSas = () => sasButton.press(false);
  const engageSas = () => {
    if (sasButton.isBlocked) return;
    // SAS shown on, whether read or predicted, has nothing to engage.
    if (sasButton.toggleView?.shown === true) return;
    sasButton.pressWith(sasCmd.with({ enabled: true }, { label: "SAS on" }));
  };
  const toggleRcs = () => rcsButton.press(false);
  const togglePrecision = () => precisionButton.press(false);
  const setSasMode = (mode: SasMode) => {
    const ordinal = sasModeOrdinal(mode);
    // A mode this screen already has on its way is not sent again, and one that was lost or refused can be.
    const onItsWay = sasModeCmd.inFlight.some(
      (row) =>
        typeof row.args === "object" &&
        row.args !== null &&
        "mode" in row.args &&
        row.args.mode === ordinal &&
        (row.predictedPhase === "in-transit" ||
          row.predictedPhase === "awaiting-reply" ||
          row.predictedPhase === "due"),
    );
    if (onItsWay) return;
    void sasModeCmd.dangerouslySendWithoutInput(
      { mode: ordinal },
      { label: `SAS mode: ${mode}` },
    );
  };

  const sasModeCommand = (mode: SasMode) =>
    sasModeCmd.with(
      { mode: sasModeOrdinal(mode) },
      { label: `SAS mode: ${mode}` },
    );

  return {
    sasRaw,
    sasUnavailableReason,
    rcsRaw,
    precisionRaw,
    toggleSas,
    engageSas,
    toggleRcs,
    togglePrecision,
    setSasMode,
    sasButton,
    rcsButton,
    precisionButton,
    sasCmd,
    sasModeCmd,
    rcsCmd,
    precisionCmd,
    sasModeCommand,
    sasCaption:
      sasBadgeMode && sasButton.toggleView?.shown === true
        ? `SAS: ${sasBadgeMode}`
        : "SAS",
    sasSides: {
      on: sasCmd.with({ enabled: true }, { label: "Toggle SAS" }),
      off: sasCmd.with({ enabled: false }, { label: "Toggle SAS" }),
    },
    rcsSides: {
      on: rcsCmd.with({ enabled: true }, { label: "Toggle RCS" }),
      off: rcsCmd.with({ enabled: false }, { label: "Toggle RCS" }),
    },
    precisionSides: {
      on: precisionCmd.with(
        { enabled: true },
        { label: "Toggle precision control" },
      ),
      off: precisionCmd.with(
        { enabled: false },
        { label: "Toggle precision control" },
      ),
    },
  };
}

const PADDLE_WORDS = ["ON", "OFF"] as const;

function paddleWord(shown: ToggleState): string {
  return shown === true ? "ON" : "OFF";
}

/** Why a control of the toggle row may be refused while the vessel cannot be flown. */
export const NOT_CONTROLLABLE = "the vessel is not controllable";
