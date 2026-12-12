import {
  createContext,
  useCallback,
  useContext,
  useRef,
  useSyncExternalStore,
} from "react";
import type { ModeForming, ModeId } from "../api/modes";
import type { PlanDevice } from "../api/types";
import { isWorldTopic } from "../delay-roles";
import type { TelemetryClient } from "./client";
import type { TimelineStore } from "./timeline-store";

/**
 * A second stream laid over the live one for a subtree, answering only the
 * Topics it names. Every other Topic, the scene, the career and the bodies
 * among them, still comes from the live stream. A prediction in planning mode is one:
 * it answers `vessel.flight` and the rest from its own store, and the live
 * store never holds a predicted value.
 */
export interface TelemetryOverlay {
  /** The mode whose values the overlay carries, such as `"planning"` for a prediction. */
  mode: ModeId;
  /** Topic ids, each covering its own field paths (`vessel.flight` covers `vessel.flight.altitudeAsl`). Not consulted when `wholeCraft` is set. */
  topics: readonly string[];
  /**
   * Set when the overlay answers for the whole craft: every Topic about a
   * craft is read from it, and one it holds no value for is not known. The
   * dashboard's own Topics (see {@link isDashboardTopic}) stay the live
   * game's, and so does a Topic about the world (see {@link isWorldTopic})
   * and one the mod keeps at home (see `isKeptAtHome`)
   * unless the overlay holds a value of it, as a recording holds the scene
   * the flight was in.
   */
  wholeCraft?: boolean;
  /**
   * Whether a Topic is about the world, by what the running mod states, which
   * covers Uplink Topics. Absent, Gonogo's own Topics are judged from the
   * contract and every Uplink Topic counts as a craft's.
   */
  isWorld?: (topic: string) => boolean;
  /**
   * The alternative runs of the craft the overlay holds for `topic`, each
   * with its weight and its samples in time order: every run but the one read
   * through the store. Empty where it holds one run only.
   */
  runs?: (topic: string) => readonly OverlayRun[];
  /**
   * The runs of a result still being worked out, as the mode's source states
   * them. Useful for showing the operator a prediction as it forms. Used by a
   * map, which draws each path as it grows. Absent once the result is
   * finished.
   */
  forming?: ModeForming;
  /**
   * Where the star is straight overhead on the body the craft is about, at
   * moments along the overlay's timeline, in degrees and in time order. Absent
   * where the mode states none.
   */
  subsolar?: readonly OverlaySubsolarPoint[];
  /**
   * The stretch of the overlay's timeline each step of the plan covers, in
   * step order. Absent where the mode states none.
   */
  steps?: readonly OverlayStepSpan[];
  /**
   * Whether a Topic is kept at home once delivered, by what the running mod
   * states (see `isKeptAtHomeTopic`). Such a Topic stays the live game's
   * under `wholeCraft`, as a world Topic does. Absent, none is.
   */
  isKeptAtHome?: (topic: string) => boolean;
  client: TelemetryClient;
  store: TimelineStore;
  /** What the overlay predicts, for a heading ("Orbit insertion, rev 3"). */
  label?: string;
}

/** Where the star is straight overhead on a body at a moment, in degrees. Held in {@link TelemetryOverlay.subsolar}. */
export interface OverlaySubsolarPoint {
  ut: number;
  latitude: number;
  longitude: number;
}

/** The stretch of an overlay's timeline one step of the plan covers. Held in {@link TelemetryOverlay.steps}. */
export interface OverlayStepSpan {
  id: string;
  kind: string;
  fromUt: number;
  toUt: number;
}

/** One alternative run of the craft an overlay holds for a Topic. Returned by {@link TelemetryOverlay.runs}. */
export interface OverlayRun {
  /** The share of the likelihood the run stands for. */
  weight: number;
  /** Each switchable device as the run has it, by game time. */
  devices?: readonly PlanDevice[];
  /** The stretch each step of the plan covers in the run. Absent where the run's steps are not known. */
  steps?: readonly {
    id: string;
    kind: string;
    fromUt: number;
    toUt: number;
    unknown?: boolean;
  }[];
  /** True where the run ends with the craft down on a body, at its last sample. */
  landed: boolean;
  samples: readonly { validAt: number; payload: unknown }[];
}

/**
 * What routes a read to the overlay: the mode on screen, which Topics the
 * overlay answers, and the client and store it answers them from. It holds for
 * as long as one prediction lasts. Useful for a hook that decides where to read
 * or how to draw and needs nothing of the runs, so the operator's screen does
 * not redraw it for each batch of the prediction. Returned by
 * {@link useTelemetryOverlayRouting}.
 */
export type OverlayRouting = Pick<
  TelemetryOverlay,
  | "mode"
  | "topics"
  | "wholeCraft"
  | "isWorld"
  | "isKeptAtHome"
  | "client"
  | "store"
>;

/** The overlay as a subscribable value, so a reader renders again for the parts it reads and not for every new object. */
export interface OverlayCell {
  get(): TelemetryOverlay | undefined;
  subscribe(listener: () => void): () => void;
}

const NO_CELL: OverlayCell = {
  get: () => undefined,
  subscribe: () => () => {},
};

export const OverlayCellContext = createContext<OverlayCell>(NO_CELL);
export const OverlayRoutingContext = createContext<OverlayRouting | undefined>(
  undefined,
);

/** The overlay laid over this subtree, as it is now. A reader renders again whenever it is sent again. */
export function useTelemetryOverlay(): TelemetryOverlay | undefined {
  const cell = useContext(OverlayCellContext);
  return useSyncExternalStore(cell.subscribe, cell.get);
}

/**
 * One part of the overlay laid over this subtree, as `select` takes it from the
 * overlay or from none, and the same value for as long as `isEqual` calls the
 * new one equal. A reader renders again only when the part it selected changes,
 * not each time the overlay's runs, forming paths or steps are sent again.
 * Useful for a widget that needs a fact about the prediction, such as whether a
 * Topic has runs, and not the runs themselves. `select` must return the same
 * value for the same overlay. Used by the map's telemetry read.
 */
export function useTelemetryOverlaySelector<Selected>(
  select: (overlay: TelemetryOverlay | undefined) => Selected,
  isEqual: (a: Selected, b: Selected) => boolean = Object.is,
): Selected {
  const cell = useContext(OverlayCellContext);
  const selectRef = useRef(select);
  selectRef.current = select;
  const kept = useRef<{ value: Selected }>();
  const get = useCallback(() => {
    const next = selectRef.current(cell.get());
    if (kept.current && isEqual(kept.current.value, next)) {
      return kept.current.value;
    }
    kept.current = { value: next };
    return next;
  }, [cell, isEqual]);
  return useSyncExternalStore(cell.subscribe, get);
}

/**
 * The routing of the overlay laid over this subtree, or undefined where none is.
 * It changes only when a new prediction starts, not when the prediction's runs,
 * forming paths or steps arrive. Useful for a hook that needs the mode on screen
 * or the store a Topic is read from and nothing of the runs. Used by the gates
 * that decide whether a widget draws.
 */
export function useTelemetryOverlayRouting(): OverlayRouting | undefined {
  return useContext(OverlayRoutingContext);
}

const DASHBOARD_PREFIXES = ["mode.", "system.", "host.", "settings."] as const;

/**
 * Whether `topic` is the dashboard's own rather than the game's: the mode it
 * is in, the Uplinks loaded, who hosts, its settings. A mode never answers
 * these, since they are how a screen learns of the mode at all.
 */
export function isDashboardTopic(topic: string): boolean {
  return DASHBOARD_PREFIXES.some((prefix) => topic.startsWith(prefix));
}

const COMMAND_CENTRE_ROSTER = "commandCentre.roster";

/** Whether `overlay` answers `topic`: the Topic id itself or one of its field paths. */
export function overlayCovers(
  overlay: Parameters<typeof routingCovers>[0] | undefined,
  topic: string,
): boolean {
  return overlay ? routingCovers(overlay, topic) : false;
}

/** Whether a read of `topic` goes to the overlay with this routing. */
export function routingCovers(
  overlay: Pick<
    TelemetryOverlay,
    "topics" | "wholeCraft" | "isWorld" | "isKeptAtHome"
  >,
  topic: string,
): boolean {
  const held = () =>
    overlay.topics.some((t) => topic === t || topic.startsWith(`${t}.`));
  if (!overlay.wholeCraft) return held();
  if (isDashboardTopic(topic)) return false;
  /* The vantage control picks from the roster and acts on the live stream, so a mode that carries no roster of its own leaves it to the live game. */
  if (topic === COMMAND_CENTRE_ROSTER) return held();
  // The world stays the live game's, except where the mode states it.
  const world = overlay.isWorld ? overlay.isWorld(topic) : isWorldTopic(topic);
  const kept = overlay.isKeptAtHome?.(topic) === true;
  return !(world || kept) || held();
}
