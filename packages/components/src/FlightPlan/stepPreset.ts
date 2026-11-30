import { type BurnMoment, burnMomentOf } from "@ksp-gonogo/core";
import { value } from "@ksp-gonogo/sitrep-sdk";
import { PRESETS, type PresetId } from "../ManeuverPlanner/presets";
import { missionClock } from "./format";
import { quantityOf } from "./inputs";
import type { PlanStep } from "./plan";

/** What a Maneuver step's picker is set to: a burn at a point of the orbit, or the time a saved step already holds. */
export type StepPresetId =
  | "capture-peri"
  | "circularize-apo"
  | "circularize-peri"
  | "custom-apo"
  | "custom-peri"
  | "custom-an"
  | "custom-dn"
  | "match-inclination"
  | "timed";

export interface StepPreset {
  id: Exclude<StepPresetId, "timed">;
  label: string;
  /** The Maneuver Planner's own words for the preset, where it has the preset. */
  description?: string;
  /** The point of the orbit the preset burns at. For `match-inclination` it is whichever node comes first, and this one stands only until the orbit says. */
  moment: BurnMoment;
  /** Whether the preset circularises: its Δv is the orbit's to give. */
  circularises: boolean;
}

/** Whether a preset's Δv is worked out from the orbit rather than entered. */
export const worksOutDv = (preset: StepPreset): boolean =>
  preset.circularises || preset.id === "match-inclination";

const planner = (id: PresetId) => {
  const found = PRESETS.find((p) => p.id === id);
  return { label: found?.label ?? id, description: found?.description };
};

/** The burn into a circular orbit at the periapsis of an escape path, offered only where the step begins on one. */
export const CAPTURE_STEP_PRESET: StepPreset = {
  id: "capture-peri",
  label: "Capture at Periapsis",
  moment: "periapsis",
  circularises: true,
};

export const STEP_PRESETS: readonly StepPreset[] = [
  {
    id: "circularize-apo",
    ...planner("circularize-apo"),
    moment: "apoapsis",
    circularises: true,
  },
  {
    id: "circularize-peri",
    ...planner("circularize-peri"),
    moment: "periapsis",
    circularises: true,
  },
  {
    id: "custom-apo",
    ...planner("custom-apo"),
    moment: "apoapsis",
    circularises: false,
  },
  {
    id: "custom-peri",
    ...planner("custom-peri"),
    moment: "periapsis",
    circularises: false,
  },
  {
    id: "custom-an",
    label: "Custom burn at Ascending node",
    moment: "ascending node",
    circularises: false,
  },
  {
    id: "custom-dn",
    label: "Custom burn at Descending node",
    moment: "descending node",
    circularises: false,
  },
  {
    id: "match-inclination",
    ...planner("match-inclination"),
    moment: "ascending node",
    circularises: false,
  },
];

/** The picker's entry for a saved step that burns at a time from lift-off. */
export function timedLabel(step: PlanStep): string {
  const at = quantityOf(step, "at")?.in("s");
  return at === undefined ? "" : `Burn at ${missionClock(at)}`;
}

/**
 * The preset a stored step reads as: the one it was saved with, where that
 * burns at the point the step is anchored to. A step that states none reads as
 * the circularising burn at an apsis where it has no Δv yet, and as a custom
 * burn where it has its own.
 */
export function presetOf(step: PlanStep): StepPresetId {
  const moment = burnMomentOf(step);
  const stated = [CAPTURE_STEP_PRESET, ...STEP_PRESETS].find(
    (p) =>
      p.id === step.inputs.preset &&
      (p.id === "match-inclination"
        ? moment === "ascending node" || moment === "descending node"
        : p.moment === moment),
  );
  if (stated) return stated.id;
  if (moment === undefined)
    return quantityOf(step, "at") === undefined ? "circularize-apo" : "timed";
  const burns = ["prograde", "normal", "radial"].some(
    (key) =>
      quantityOf(step, key)?.in("m/s").abs().greaterThan(value("m/s", 0)) ===
      true,
  );
  const found = STEP_PRESETS.find(
    (p) => p.moment === moment && p.circularises === !burns,
  );
  const custom = STEP_PRESETS.find(
    (p) => p.moment === moment && !p.circularises,
  );
  return (found ?? custom)?.id ?? "circularize-apo";
}

/**
 * `picked` as it reads on the orbit the step begins on: an escape path has no
 * orbit to circularise, so its circularising entry is the capture, and a closed
 * orbit has nothing to capture.
 */
export function presetOn(
  picked: StepPresetId,
  escaping: boolean,
): StepPresetId {
  if (escaping)
    return picked.startsWith("circularize-") ? "capture-peri" : picked;
  return picked === "capture-peri" ? "circularize-peri" : picked;
}

/**
 * The presets offered on the orbit a step begins on. An escape path is offered
 * its capture and a custom burn at its one periapsis, and whatever the step is
 * already set to.
 */
export function presetsOn(
  escaping: boolean,
  current: StepPresetId,
): readonly StepPreset[] {
  if (!escaping) return STEP_PRESETS;
  return [
    CAPTURE_STEP_PRESET,
    ...STEP_PRESETS.filter((p) => p.id === "custom-peri" || p.id === current),
  ];
}
