import { PerfBudget } from "@ksp-gonogo/sitrep-sdk";

/**
 * Lambert solves per second across every body-transfer plan.
 *
 * A moon plan costs about fifteen hundred solves and a planet plan about two thousand, so a
 * plan fits inside a frame. The budget is there to catch a plan rebuilt on every render,
 * which burns a core for an answer that has not changed. Threshold is four full planet
 * plans per second.
 */
export const BODY_TRANSFER_SOLVE_BUDGET = new PerfBudget({
  name: "Body transfer Lambert solves/sec",
  threshold: 8000,
  windowMs: 1000,
  unit: "solves",
});
