import type { ActionGroup } from "@ksp-gonogo/core";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";

export type UnavailableReason =
  | "State unreadable"
  | "Paused"
  | "No signal"
  | "Not reported"
  | "Unknown group";

export const UNAVAILABLE_TITLES: Record<UnavailableReason, string> = {
  "State unreadable":
    "The backend reported this group but could not read whether it is engaged, so the toggle is held",
  Paused: "The action group can't fire right now",
  "No signal": "The action group can't fire right now",
  "Not reported":
    "Configured, but no backend has reported this group, so its state is unknown",
  "Unknown group":
    "The configured id is not an action group the game has, so the button is disabled",
};

/** In precedence order, an unknown id first because no other reason applies to a group that does not exist; "Not reported" is last because it alone names a cause that is not about the press itself. */
export function unavailableReasonOf({
  stateUnreadable,
  isPaused,
  commConnected,
  provenance,
}: {
  stateUnreadable: boolean;
  isPaused: boolean | undefined;
  commConnected: boolean | undefined;
  provenance: ActionGroup["provenance"];
}): UnavailableReason | null {
  if (provenance === "unknown") return "Unknown group";
  if (stateUnreadable) return "State unreadable";
  if (isPaused === true) return "Paused";
  if (commConnected === false) return "No signal";
  if (provenance === "assumed") return "Not reported";
  return null;
}

/** The Stage button's name, whose face shows the stage the next press fires. */
export const STAGE_WORD = "Stage";

export function stateLabelOf(value: unknown): string {
  // `null` (reported, unreadable) and `undefined` (never arrived) are both unknown, never OFF.
  if (value == null) return NULL_DISPLAY;
  if (typeof value === "number") return String(value);
  return value === true ? "ON" : "OFF";
}
