import { applyPlan, craftId } from "./planStore";

/** The game save a test's craft are in. */
export const SAVE = "Apollo";

/** The craft the editor holds in the tests that say a save is loaded. */
export const EDITOR_CRAFT = craftId("VAB", "Test craft");

/** Says that `SAVE` is loaded and the VAB holds `EDITOR_CRAFT`, on a fixture's or a stream's `emit`. */
export function loadSave(
  emit: (topic: string, payload: unknown) => void,
): void {
  emit("ksp.saves", { save: SAVE, quicksave: null, previousQuicksave: null });
  emit("editor.craft", {
    revision: 1,
    facility: 1,
    name: "Test craft",
    mass: 10,
    dryMass: 8,
    centreOfMass: null,
    dvReady: true,
    dvBody: "Kerbin",
    dvAltitude: 0,
    stages: [],
    deltaV: null,
    actionGroups: [],
    customGroups: [],
  });
}

/** Applies a plan to a craft of `SAVE`. */
export function applyHere(craft: string, planId: string): void {
  applyPlan({ save: SAVE, craft }, planId);
}
