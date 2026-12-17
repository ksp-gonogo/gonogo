import {
  type BudgetProvenance,
  CORE_UPLINK_CLIENT,
  type DeltaVBudget,
  deriveDeltaVBudget,
} from "@ksp-gonogo/sitrep-sdk/spine";

/** A {@link DeltaVBudget} that says when it was observed but not how long ago. */
export type UnagedDeltaVBudget = Omit<DeltaVBudget, "budget"> & {
  budget: Omit<BudgetProvenance, "ageSec">;
};

/**
 * The active vessel's delta-v budget without its age, so a reader renders again
 * only when the budget changes. `DELTA_V_BUDGET` carries an age that moves with
 * the view time, so any Topic's new sample wakes its readers. Used by the widgets that
 * show or check delta-v, none of which draws the age.
 */
export const UNAGED_DELTA_V_BUDGET = CORE_UPLINK_CLIENT.registerProcessor({
  id: "unaged-delta-v-budget",
  deps: [{ reading: "dv.summary" }, "dv.stages", "vessel.structure"] as const,
  compute: ([summary, stages, structure], frame): UnagedDeltaVBudget => {
    const derived = deriveDeltaVBudget(
      summary,
      stages,
      structure?.currentStage ?? undefined,
      frame.viewUt,
    );
    const { ageSec: _ageSec, ...budget } = derived.budget;
    return { ...derived, budget };
  },
});
