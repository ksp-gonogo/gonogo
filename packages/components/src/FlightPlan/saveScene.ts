import { applyPlan } from "./planStore";

/** The game save a test's craft are in. */
export const SAVE = "Apollo";

/** Says that `SAVE` is loaded, on a fixture's or a stream's `emit`. */
export function loadSave(
  emit: (topic: string, payload: unknown) => void,
): void {
  emit("ksp.saves", { save: SAVE, quicksave: null, previousQuicksave: null });
}

/** Applies a plan to a craft of `SAVE`. */
export function applyHere(craft: string, planId: string, atUt?: number): void {
  applyPlan({ save: SAVE, craft }, planId, atUt);
}
