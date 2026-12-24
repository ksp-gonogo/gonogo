import type { FlightPlan } from "../../src/FlightPlan/plan";
import { applyPlan, savePlan } from "../../src/FlightPlan/planStore";

/**
 * A scene's `_flightPlan` block: a plan as JSON, and the craft of a game save it
 * is applied to. The scene also emits `ksp.saves` naming that save. The plan
 * store is shared by every scene on a page, so each scene names its own save.
 */
interface SceneFlightPlan {
  save: string;
  craft: string;
  plan: FlightPlan;
}

function isSceneFlightPlan(block: unknown): block is SceneFlightPlan {
  if (typeof block !== "object" || block === null) return false;
  if (!("save" in block && "craft" in block && "plan" in block)) return false;
  const { save, craft, plan } = block;
  return (
    typeof save === "string" &&
    typeof craft === "string" &&
    typeof plan === "object" &&
    plan !== null &&
    "id" in plan &&
    "steps" in plan &&
    Array.isArray(plan.steps)
  );
}

/** Saves and applies the plan a scene carries, if it carries one. */
export function seedFlightPlan(fixture: Record<string, unknown>): void {
  const block = fixture._flightPlan;
  if (!isSceneFlightPlan(block)) return;
  const { save, craft, plan } = block;
  savePlan({ ...plan, save });
  applyPlan({ save, craft }, plan.id);
}
