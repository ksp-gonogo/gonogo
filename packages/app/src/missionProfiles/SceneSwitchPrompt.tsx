import { useGameContext } from "@ksp-gonogo/core";
import { logger } from "@ksp-gonogo/logger";
import { FabPrompt } from "@ksp-gonogo/ui";
import { useEffect, useRef, useState } from "react";
import { useMissionProfilesService } from "./MissionProfilesContext";
import {
  type BindableScene,
  type MissionProfile,
  SCENE_PHRASES,
} from "./MissionProfilesService";
import type { ProfileDashboard } from "./ProfileDashboard";

const log = logger.tag("scene-follow");

/** One log line per scene the game arrives at, saying what scene following did there, so a layout that did not follow can be read from the log. */
function logArrival(
  scene: string,
  profile: MissionProfile | null | undefined,
  outcome: string,
): void {
  const matched = profile
    ? `matched layout "${profile.name}" (auto-switch ${profile.autoSwitch ? "on" : "off"})`
    : "no layout bound";
  log.info(`arrived at ${scene}: ${matched}, ${outcome}`);
}

interface SceneSwitchPromptProps {
  /** Switches the dashboard, either via the prompt or auto-switch. */
  dashboard: ProfileDashboard;
}

/**
 * Watches `kc.scene` and shows a sausage-shaped prompt next to the
 * dashboard FAB whenever a fresh scene transition arrives that matches
 * a tagged Mission Profile. Tap the prompt → the profile becomes current;
 * dismiss → it goes away and won't return until the next *new* scene
 * transition.
 *
 * If the matching profile has `autoSwitch === true`, the swap fires
 * immediately and no prompt is shown.
 *
 * The model is "never switch away because of a scene change, only
 * switch *to* a profile when entering a tagged scene". The scene reads
 * as Unknown until the first telemetry frame arrives, so the first known
 * scene is the starting point rather than a transition: reloading the
 * page never prompts for the scene the game is already in, with one exception:
 * a current layout bound only to other scenes is offered the layout of the
 * scene the game is in (a screen with no current layout still opens on the
 * layout bound to it with auto-switch).
 *
 * Designed to live inside a `BannerStack`, so positioning is in-flow,
 * no `bottom` prop. The stack owns viewport placement.
 */
export function SceneSwitchPrompt({
  dashboard,
}: Readonly<SceneSwitchPromptProps>) {
  const { scene } = useGameContext();
  const svc = useMissionProfilesService();
  const previousSceneRef = useRef<string | null>(null);
  const [active, setActive] = useState<{
    scene: BindableScene;
    profile: MissionProfile;
  } | null>(null);

  useEffect(() => {
    // No telemetry yet: not a scene, so neither the start nor a change.
    if (!scene || scene === "Unknown") return;
    const previous = previousSceneRef.current;
    previousSceneRef.current = scene;

    if (previous === null) {
      /* With no current layout there is nothing to keep, so the scene's own layout opens straight away. */
      const bound =
        svc.getCurrentId() === null ? svc.findForScene(scene) : null;
      if (bound?.autoSwitch) {
        logArrival(scene, bound, "first scene, switched");
        dashboard.switchTo(bound.id, {
          kind: "scene",
          scene: scene as BindableScene,
        });
        return;
      }
      /*
       * A layout made for other scenes only, opened at a scene with a layout of
       * its own, mostly shows widgets that cannot read anything here, so the
       * switch is offered once. It is never taken without the operator.
       */
      const current = svc.getCurrent();
      const own = svc.findForScene(scene);
      if (
        current &&
        own &&
        own.id !== current.id &&
        (current.sceneBindings?.length ?? 0) > 0 &&
        !current.sceneBindings?.includes(scene as BindableScene)
      ) {
        logArrival(scene, own, "first scene, prompt shown");
        setActive({ scene: scene as BindableScene, profile: own });
        return;
      }
      logArrival(
        scene,
        own,
        current
          ? `first scene, kept current layout "${current.name}"`
          : "first scene, no current layout",
      );
      return;
    }
    if (scene === previous) return;

    const profile = svc.findForScene(scene);
    if (!profile) {
      logArrival(scene, null, "nothing to do");
      // No binding: leave any existing prompt alone (it's for the previous transition, the auto-dismiss will clear it).
      return;
    }

    if (profile.id === svc.getCurrentId()) {
      logArrival(scene, profile, "already current");
      setActive(null);
      return;
    }

    if (profile.autoSwitch) {
      logArrival(scene, profile, "switched");
      dashboard.switchTo(profile.id, {
        kind: "scene",
        scene: scene as BindableScene,
      });
      setActive(null);
      return;
    }

    logArrival(scene, profile, "prompt shown");
    setActive({ scene: scene as BindableScene, profile });
  }, [scene, svc, dashboard]);

  if (!active) return null;

  return (
    <FabPrompt
      label={`Now ${SCENE_PHRASES[active.scene]}: switch to ${active.profile.name}?`}
      acceptLabel={`Switch to layout ${active.profile.name}`}
      onAccept={() => {
        dashboard.switchTo(active.profile.id, {
          kind: "scene",
          scene: active.scene,
        });
        setActive(null);
      }}
      onDismiss={() => setActive(null)}
    />
  );
}
