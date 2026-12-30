import { useScreen } from "@ksp-gonogo/core";
import { usePeerClient } from "../peer/PeerClientContext";

/**
 * Whether this screen sends logs by its own analytics setting, which is true
 * only of mission control hosting the game. A pilot sends nothing of its own,
 * and a screen that joined another host follows that host's setting. Used to
 * show the analytics switch only where turning it does something.
 */
export function useOwnsAnalyticsSetting(): boolean {
  const screen = useScreen();
  const host = usePeerClient();
  return screen === "main" && host === null;
}
