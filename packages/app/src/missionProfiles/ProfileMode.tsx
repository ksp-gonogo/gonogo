import { useGameContext } from "@ksp-gonogo/core";
import { useModes } from "@ksp-gonogo/sitrep-sdk";
import { useScreenMode } from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useSyncExternalStore } from "react";
import {
  enterableBy,
  enteredByScreen,
  enterModeHere,
} from "../modes/screenModes";
import { useMissionProfilesService } from "./MissionProfilesContext";

/**
 * Enters the mode this screen's current layout names, once the game is in a
 * scene that mode can be entered in: on arriving in that scene with that
 * layout, and on switching to it there. Leaving the mode is left to the
 * operator.
 */
export function ProfileMode() {
  const svc = useMissionProfilesService();
  const current = useSyncExternalStore(
    (cb) => svc.subscribe(cb),
    () => svc.getCurrent(),
    () => svc.getCurrent(),
  );
  const { scene, seat } = useGameContext();
  const modes = useModes().filter(enteredByScreen);
  const mode = modes.find(
    (m) => m.screenEntry.layout && m.id === current?.entersMode,
  );
  const inMode = useScreenMode()?.mode === mode?.id;
  const wanted = mode !== undefined && enterableBy(mode, scene, seat);
  const id = current?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: entered once per layout and arrival in the scene, not again when the operator leaves the mode
  useEffect(() => {
    if (!wanted || !mode || inMode) return;
    /*
     * A scene change can switch the layout in an effect that ran just before
     * this one, so the layout rendered with may already be gone: the mode is
     * entered only if the layout now showing still names it.
     */
    if (svc.getCurrent()?.entersMode !== mode.id) return;
    enterModeHere(mode);
  }, [wanted, id, scene]);
  return null;
}
