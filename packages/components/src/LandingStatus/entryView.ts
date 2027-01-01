import type { Value } from "@ksp-gonogo/sitrep-sdk";
import { ATMOSPHERIC_SITE_GATE_M } from "./siteGate";

/** How high above the ground the four terrain plots are kept once they are up, so a craft about the height they arrive at does not swap the layout back and forth. */
const SITE_KEPT_BELOW_M = 12_000;

/** How far above the top of the air the entry is drawn, as a share of the air's depth: the last of the coast, and the craft meeting the air. */
export const ENTRY_TOP = 8 / 7;

/** What the plots of a descent are about: the way down through the air, or the ground under it. */
export type DescentView = "entry" | "site";

/** What the widget reads of the craft to choose between them. */
export interface ViewReading {
  vesselId: string | undefined;
  /** Changes when a revert, a load or a restart of the game takes the descent back. */
  timeline: unknown;
  /** The craft is down, or its flight ended in a crash. */
  over: boolean;
  /** Height of the top of the body's air, m, or 0 for a body with none. */
  airDepth: number;
  /** Above sea level. */
  altitude: Value<"m"> | undefined;
  /** Above the ground. */
  height: Value<"m"> | undefined;
  /** Negative while coming down. */
  verticalSpeed: Value<"m/s"> | undefined;
  /** The craft's path clears the air and the ground both. */
  inOrbit: boolean;
}

/** The view that stands, with what it was chosen for. */
export interface ViewHeld {
  view: DescentView;
  /** The terrain plots have been up on this descent, so they stay through a bounce back above the height they arrive at. */
  siteReached: boolean;
  /** The craft came to this view from the other one on the same descent, through the height between them. */
  through: boolean;
  vesselId: string | undefined;
  timeline: unknown;
}

/**
 * The view to draw, given the one drawn before. The entry begins once the
 * craft is falling at or near the air on a path that meets it, and gives way
 * to the four terrain plots at the height the game begins to read the ground. Once begun it stands
 * through a short climb, and ends where the craft leaves the air again or is
 * down.
 */
export function nextView(
  before: ViewHeld | undefined,
  now: ViewReading,
): ViewHeld {
  const { vesselId, timeline, altitude, height } = now;
  const same =
    before !== undefined &&
    before.vesselId === vesselId &&
    Object.is(before.timeline, timeline);
  const at = (
    view: DescentView,
    siteReached: boolean,
    through = false,
  ): ViewHeld => ({
    view,
    siteReached,
    through,
    vesselId,
    timeline,
  });
  if (now.over || now.airDepth <= 0 || now.inOrbit) return at("site", false);
  if (altitude === undefined) return same ? before : at("site", false);
  if (altitude.greaterThan(now.airDepth * ENTRY_TOP)) return at("site", false);

  const nearGround = height?.lessThan(ATMOSPHERIC_SITE_GATE_M) === true;
  const siteKept =
    same && before.siteReached && height?.lessThan(SITE_KEPT_BELOW_M) === true;
  if (nearGround || siteKept)
    return at(
      "site",
      true,
      same && (before.view === "entry" || before.through),
    );

  const falling = now.verticalSpeed?.lessThan(0) === true;
  const begun = same && before.view === "entry";
  const bounced =
    same && (before.through || (before.view === "site" && before.siteReached));
  return at(falling || begun ? "entry" : "site", false, bounced);
}
