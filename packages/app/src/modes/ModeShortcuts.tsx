import { useGameContext } from "@ksp-gonogo/core";
import { isTextEntry } from "@ksp-gonogo/serial";
import { getModes } from "@ksp-gonogo/sitrep-sdk";
import { exitScreenMode, getScreenMode } from "@ksp-gonogo/sitrep-sdk/spine";
import { useEffect, useRef } from "react";
import { dialogIsOpen } from "../components/DashboardShortcuts";
import { browserKeyboardSystem } from "../keyboardSystem";
import { enterableIn, enteredByScreen, enterModeHere } from "./screenModes";

/**
 * Each mode's keyboard shortcut on this screen: Cmd with the mode's letter on
 * a Mac, Ctrl with it elsewhere, enters the mode on this screen, or leaves it
 * when the screen is already in it, exactly as the mode's button does. It acts
 * only at mission control, in a scene the mode can be entered in, while
 * nothing is being typed and no dialog is open. Only a key it acts on is kept
 * from the browser, so the same chord prints the page anywhere it does not
 * act. Renders nothing; mount it once per screen.
 */
export function ModeShortcuts() {
  const { scene, seat } = useGameContext();
  const at = useRef({ scene, seat });
  at.current = { scene, seat };

  useEffect(() => {
    /*
     * A chord with Cmd or Ctrl, which the keyboard input device never reads,
     * so no key bound to a widget's action can collide with it.
     */
    const mac = browserKeyboardSystem() === "macos";
    function onKeyDown(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      if (e.altKey || e.shiftKey) return;
      if (mac ? !e.metaKey || e.ctrlKey : !e.ctrlKey || e.metaKey) return;
      if (isTextEntry(e.target instanceof Element ? e.target : null)) return;
      if (dialogIsOpen()) return;
      if (at.current.seat !== "mission-control") return;
      const key = e.key.toLowerCase();
      const mode = getModes()
        .filter(enteredByScreen)
        .find((m) => m.screenEntry.shortcutKey === key);
      if (!mode || !enterableIn(mode, at.current.scene)) return;
      e.preventDefault();
      if (getScreenMode()?.mode === mode.id) exitScreenMode();
      else enterModeHere(mode);
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return null;
}
