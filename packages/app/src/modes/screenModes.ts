import { modeOnSeat } from "@ksp-gonogo/core";
import type {
  ModeDefinition,
  ModeScreenEntry,
  Seat,
} from "@ksp-gonogo/sitrep-sdk";
import { enterScreenMode } from "@ksp-gonogo/sitrep-sdk/spine";
import { type KeyboardSystem, modKeyName } from "../keyboardSystem";

/** A mode that one screen can enter by itself. */
export type ScreenEnteredMode = ModeDefinition & {
  screenEntry: ModeScreenEntry;
};

export const enteredByScreen = (
  mode: ModeDefinition,
): mode is ScreenEnteredMode => mode.screenEntry !== undefined;

/** Puts this screen alone into `mode`, as its button, its layout or its shortcut does. */
export function enterModeHere(mode: ScreenEnteredMode): void {
  enterScreenMode({
    mode: mode.id,
    name: mode.name,
    answers: mode.screenEntry.answers,
    modelled: mode.screenEntry.modelled,
  });
}

/** Whether this screen can enter `mode` in `scene`. */
export const enterableIn = (mode: ScreenEnteredMode, scene: string) =>
  mode.screenEntry.scenes.includes(scene);

/** Whether a screen at `seat` can enter `mode` in `scene`: in a scene it lists, and on a seat it does not opt out of. */
export const enterableBy = (
  mode: ScreenEnteredMode,
  scene: string,
  seat: Seat,
) => enterableIn(mode, scene) && modeOnSeat(mode, seat);

/** A mode's shortcut as the operator presses it, such as "Ctrl+P", or `undefined` when it has none. */
export function shortcutWords(
  mode: ScreenEnteredMode,
  system?: KeyboardSystem,
): string | undefined {
  const key = mode.screenEntry.shortcutKey;
  return key ? `${modKeyName(system)}+${key.toUpperCase()}` : undefined;
}
