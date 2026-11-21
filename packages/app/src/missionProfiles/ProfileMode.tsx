import { useGameContext } from "@ksp-gonogo/core";
import { useModes } from "@ksp-gonogo/sitrep-sdk";
import { useScreenMode } from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useSyncExternalStore } from "react";
import {
  enterableIn,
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
  const mode = useModes()
    .filter(enteredByScreen)
    .find((m) => m.screenEntry.layout && m.id === current?.entersMode);
  const inMode = useScreenMode()?.mode === mode?.id;
  const wanted =
    mode !== undefined &&
    enterableIn(mode, scene) &&
    seat === "mission-control";
  const id = current?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: entered once per layout and arrival in the scene, not again when the operator leaves the mode
  useEffect(() => {
    if (wanted && mode && !inMode) enterModeHere(mode);
  }, [wanted, id, scene]);
  return null;
}
