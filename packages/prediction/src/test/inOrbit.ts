import type { PlanStep, PredictionInput } from "../types";
import { munCraft } from "./fixtures";
import { stockSystem } from "./system";

const KERBIN_MU = 3_531_600_000_000;
/** The game time the editor fixture was read at. */
const UT = 77_560;
export const ORBIT_RADIUS = 600_000 + 100_000;
/** The decoupler between the two stages of the fixture craft. */
const DECOUPLER = "3575096243";

/** The fixture craft's upper stage alone, in a circular 100 km orbit of Kerbin, its engine lit by the stage that dropped the lower one. */
export function inOrbit(steps: readonly PlanStep[]): PredictionInput {
  const base = munCraft();
  const below = new Set<string>([DECOUPLER]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of base.craft.parts)
      if (p.parentId && below.has(p.parentId) && !below.has(p.id)) {
        below.add(p.id);
        grew = true;
      }
  }
  const speed = Math.sqrt(KERBIN_MU / ORBIT_RADIUS);
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.filter((p) => !below.has(p.id)),
    },
    system: stockSystem(UT),
    start: {
      position: [ORBIT_RADIUS, 0, 0],
      velocity: [0, speed, 0],
      stage: 1,
    },
    plan: { steps },
  };
}
