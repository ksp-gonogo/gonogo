import { type SpaceCenterState, useStream } from "@ksp-gonogo/sitrep-client";
import type { ModeId } from "@ksp-gonogo/sitrep-sdk";
import {
  type Seat,
  useSeat,
  useTelemetryOverlayRouting,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { usePlanningActive, useReplayActive } from "../modes";
import { useTelemetry } from "./useTelemetry";

export type GameScene =
  | "Flight"
  | "SpaceCenter"
  | "Editor"
  | "TrackingStation"
  | "MainMenu"
  | "Other"
  | "Unknown";

export type CareerMode = "CAREER" | "SCIENCE" | "SANDBOX" | "Unknown";

export interface GameContext {
  /**
   * Coarse scene id surfaced by the GonogoTelemetry plugin's `kc.scene`.
   * `"Unknown"` when telemetry hasn't arrived yet (vs `"Other"` which
   * means KSP is in a scene we don't enumerate, e.g. mid-load).
   */
  scene: GameScene;
  /** Convenience derived from `scene === "Flight"`. */
  inFlight: boolean;
  /** Where the operator sits. Part of this answer because what a widget may show depends on it. */
  seat: Seat;
  /**
   * The mode the widget is showing: `"planning"` at mission control in the
   * vehicle editor or under a prediction in planning mode, `"replay"` while a recorded
   * flight plays back, and `"live"` otherwise. The pilot seat is never in
   * planning mode. `inFlight` stays false in planning mode.
   */
  mode: ModeId;
  /**
   * True when the active vessel is in `PRELAUNCH` situation, false when it is
   * confirmed not to be. Implies `inFlight` (KSP only sets prelaunch after the
   * flight scene loads).
   *
   * `undefined` when nothing has reported occupancy yet. A gate reading
   * `!padOccupied` would otherwise proceed on a dropped frame, because
   * "the pad is clear" and "we have not heard" were one value.
   *
   * `scene` and this arrive on different channels, so they can disagree for a
   * frame or two around a scene change. The context reports both as read
   * rather than reconciling them: inventing a scene from an occupancy (or
   * suppressing an occupancy that contradicts the scene) would be this hook
   * asserting something neither channel said.
   */
  padOccupied: boolean | undefined;
  /**
   * The save's career mode. `"Unknown"` when the value hasn't
   * arrived yet. Sandbox saves are a meaningful state to detect
   * (gate career-only widgets): don't lump it in with Unknown.
   */
  careerMode: CareerMode;
  /** True when careerMode is `"CAREER"` or `"SCIENCE"`, i.e. funds and/or science meaningful. */
  isCareerLike: boolean;
  /**
   * Whether spending career funds actually costs anything in this mode. Only
   * career charges funds; sandbox and science do not.
   *
   * An unknown mode counts as charging. A widget guarding a spend has to decide
   * what to do before the mode arrives, and permitting the spend is the wrong
   * direction to be wrong in: a craft's cost is a property of the craft and
   * arrives in every mode, so the alternative is an affordability check with
   * nothing to check against.
   */
  chargesFunds: boolean;
  /** As `chargesFunds`, for science points: career and science both charge them. */
  chargesScience: boolean;
  /**
   * True when we have telemetry but no live game context (no flight,
   * no save). Used by widgets to decide whether to dim, distinguishes
   * "data sources connected but nothing happening" from "data sources
   * still booting up".
   *
   * Any of the three reads answering at all counts, including a pad occupancy
   * reported `false`: hearing "the active vessel is not in prelaunch" is
   * hearing from the game.
   */
  hasGameSignal: boolean;
}

const KNOWN_SCENES: ReadonlySet<GameScene> = new Set<GameScene>([
  "Flight",
  "SpaceCenter",
  "Editor",
  "TrackingStation",
  "MainMenu",
  "Other",
]);

/**
 * `Sitrep.Contract.GameMode`'s enum declaration order (`contract.ts`:
 * Sandbox 0 / Career 1 / Science 2 / Unknown 3), index-matched so the
 * mapped `career.mode.mode` ordinal resolves via a plain array lookup.
 */
export const GAME_MODE_ORDINAL: readonly CareerMode[] = [
  "SANDBOX",
  "CAREER",
  "SCIENCE",
  "Unknown",
];

/**
 * `career.mode.mode` is the mod's `GameMode` enum ordinal, since
 * `CareerMode.mode` is serialized as `(int)mode` on the wire, not the enum
 * name. Anything else is not a mode this app knows.
 */
function resolveCareerMode(raw: unknown): CareerMode {
  if (typeof raw !== "number") return "Unknown";
  return GAME_MODE_ORDINAL[raw] ?? "Unknown";
}

/**
 * Bundled subscription to KSP context telemetry. Widgets read this
 * single hook to decide whether their own data is "live", most flight
 * widgets dim themselves outside `Flight`, career-only widgets dim
 * outside `isCareerLike`, etc.
 *
 * Three subscriptions, one render.
 */
export function useGameContext(): GameContext {
  // Canonical Topic reads (former flat kc.*/career.* keys resolved
  // through map-topic.ts): kc.scene -> spaceCenter.scene.scene and
  // career.mode -> career.mode.mode (the numeric GameMode ordinal
  // resolveCareerMode below maps to a display string), both plain one-arg
  // Topic reads; kc.padOccupied -> the DERIVED spaceCenter.state channel
  // (space-center-state.ts, off spaceCenter.launchSites), read via useStream.
  // Both are DISCRETE game states that change by event, and both are declared
  // unmodellable, so neither ever carries a reckoning and the only question is
  // what a held one means. The answer is: it is still true. The game does not leave
  // the Flight scene or stop being a career because a telemetry frame went
  // missing, and every widget downstream uses this to decide whether to DIM
  // itself, so treating a held scene as unknown would blank half the dashboard
  // on one dropped frame. Nothing-ever-arrived stays `undefined` and falls
  // through to "Unknown", which is the honest answer to not knowing yet.
  const sceneReading = useTelemetry("spaceCenter.scene");
  const sceneRaw =
    sceneReading.state === "observed" || sceneReading.state === "held"
      ? sceneReading.value.scene
      : undefined;
  // `null` (the list carried no occupancy) and `undefined` (no derived state
  // yet) are the same answer to a caller: nobody has told us.
  // Held on the same terms as the scene above.
  const padReading = useStream<SpaceCenterState>("spaceCenter.state");
  const padOccupiedRaw =
    padReading.state === "observed" || padReading.state === "held"
      ? (padReading.value.padOccupied ?? undefined)
      : undefined;
  const careerModeReading = useTelemetry("career.mode");
  const careerModeRaw =
    careerModeReading.state === "observed" || careerModeReading.state === "held"
      ? careerModeReading.value.mode
      : undefined;

  const scene: GameScene =
    typeof sceneRaw === "string" && KNOWN_SCENES.has(sceneRaw as GameScene)
      ? (sceneRaw as GameScene)
      : "Unknown";

  const careerMode: CareerMode = resolveCareerMode(careerModeRaw);

  const inFlight = scene === "Flight";
  const seat = useSeat();
  const overlay = useTelemetryOverlayRouting();
  const planningActive = usePlanningActive();
  const replayActive = useReplayActive();
  const mode: ModeId =
    seat === "mission-control" && overlay
      ? overlay.mode
      : planningActive
        ? "planning"
        : replayActive
          ? "replay"
          : "live";
  const padOccupied = padOccupiedRaw;
  const isCareerLike = careerMode === "CAREER" || careerMode === "SCIENCE";
  const chargesFunds = careerMode === "CAREER" || careerMode === "Unknown";
  const chargesScience = careerMode !== "SANDBOX";
  const hasGameSignal =
    scene !== "Unknown" ||
    careerMode !== "Unknown" ||
    padOccupied !== undefined;

  return {
    scene,
    inFlight,
    seat,
    mode,
    padOccupied,
    careerMode,
    isCareerLike,
    chargesFunds,
    chargesScience,
    hasGameSignal,
  };
}
