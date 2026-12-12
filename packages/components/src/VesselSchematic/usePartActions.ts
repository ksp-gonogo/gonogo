import { useStream } from "@ksp-gonogo/sitrep-client";
import type { PartActionEntry, PartActions } from "@ksp-gonogo/sitrep-sdk";
import {
  overlayCovers,
  useTelemetryOverlayRouting,
} from "@ksp-gonogo/sitrep-sdk/spine";

/** The dynamic per-part PAW namespace. Must match `PartActionsViewProvider.PartActionsPrefix`, which `partActions.cs-sync.test.ts` reads out of the C# source. */
export const PART_ACTIONS_TOPIC_PREFIX = "vessel.partActions.";

/** The concrete wire topic carrying one part's action list. */
export function partActionsTopic(flightId: number | string): string {
  return `${PART_ACTIONS_TOPIC_PREFIX}${flightId}`;
}

const NO_WINDOWS: readonly PartActionEntry[] = [];
const NO_ROWS: readonly PartWindowRow[] = [];

/** One non-button row of a part's window: a label, switch, slider, option list, cycle or resource. */
export type PartWindowRow = PartActions["window"][number];

export interface PartActionsRead {
  /** The part's PAW buttons, or `undefined` until the first frame lands. */
  actions: readonly PartActionEntry[] | undefined;
  /** Buttons only someone at the game's own screen can finish, drawn disabled. */
  gameWindows: readonly PartActionEntry[];
  /** The part's window rows that are not buttons, in the order the game draws them. */
  rows: readonly PartWindowRow[];
  /** True while the subscription is unanswered: a real wait under signal delay, and not the same as no actions. */
  pending: boolean;
  /** True when no answer is coming: nothing publishes the part's actions on this install, or the mode on screen answers for the craft and holds none. */
  unowned: boolean;
}

/**
 * Subscribes one part's PAW action list and window rows. The mod reads a
 * part's window only while its topic has a subscriber, so the id is required.
 * The Vessel Schematic mounts one for every part while it is on screen, so a
 * part opened later finds a reading already held. The list is live, so it is also the read-back for an invoke
 * ("Extend" becomes "Retract" a signal delay later), and nothing mutates
 * optimistically.
 */
export function usePartActions(flightId: number): PartActionsRead {
  // A dynamic sub-topic has no `TopicId` member, so `useStream`; its prefix is carried so the store does not split it into a field path.
  const topic = partActionsTopic(flightId);
  const reading = useStream<PartActions>(topic);
  // A mode that answers for the craft is never sent what it lacks, so the wait would not end.
  const overlay = useTelemetryOverlayRouting();
  const unanswered =
    overlayCovers(overlay, topic) && !overlay?.topics.includes(topic);
  // What a part offers changes only when an action fires, so the list holds.
  const payload =
    reading.state === "observed" || reading.state === "held"
      ? reading.value
      : undefined;

  return {
    actions: payload?.actions,
    gameWindows: payload?.gameWindows ?? NO_WINDOWS,
    rows: payload?.window ?? NO_ROWS,
    pending: !unanswered && reading.state === "pending",
    unowned: unanswered || reading.state === "unowned",
  };
}
