import { stockAero } from "./aero/stock";
import { holdPilot } from "./pilot/holdPilot";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput } from "./types";

const RADIUS = 600_000;
const MU = 3_531_600_000_000;
const DECOUPLER = "3575096243";

/** The upper stage alone in a circular orbit heading east, pointed where `attitude` says, burning and told to hold level along the horizon. */
function startedAt(attitude: {
  heading: number;
  pitch: number;
}): PredictionInput {
  const base = twoStageCraft();
  const below = new Set<string>([DECOUPLER]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const p of base.craft.parts)
      if (p.parentId && below.has(p.parentId) && !below.has(p.id)) {
        below.add(p.id);
        grew = true;
      }
  }
  const r = RADIUS + 100_000;
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.filter((p) => !below.has(p.id)),
    },
    system: stockSystem(77_560),
    start: {
      position: [r, 0, 0],
      velocity: [0, Math.sqrt(MU / r), 0],
      stage: 1,
      throttle: 1,
      attitude: { ...attitude, roll: 0 },
      hold: {
        attitude: { kind: "heading", heading: 90, pitch: 0 },
        changes: [],
      },
    },
    plan: { steps: [] },
  };
}

async function firstControl(attitude: { heading: number; pitch: number }) {
  const input = startedAt(attitude);
  const run = await simulate(input, {
    paths: keplerPaths,
    aero: stockAero,
    pilot: holdPilot(input.start?.hold ?? { changes: [] }, 1),
    maxTime: 5,
    record: "full",
  });
  const moving = run.samples.filter(
    (s) => s.control.pitch !== 0 || s.control.yaw !== 0,
  );
  return moving[0]?.control;
}

describe("the pitch and yaw a craft reports while it turns to a held heading", () => {
  it("reports a positive pitch for a craft whose nose is low and turns up", async () => {
    const control = await firstControl({ heading: 90, pitch: -20 });
    expect(control?.pitch).toBeGreaterThan(0.01);
  });

  it("reports a negative pitch for a craft whose nose is high and turns down", async () => {
    const control = await firstControl({ heading: 90, pitch: 20 });
    expect(control?.pitch).toBeLessThan(-0.01);
  });

  it("reports a positive yaw for a craft pointed left of its heading, which turns right", async () => {
    const control = await firstControl({ heading: 70, pitch: 0 });
    expect(control?.yaw).toBeGreaterThan(0.01);
  });

  it("reports a negative yaw for a craft pointed right of its heading, which turns left", async () => {
    const control = await firstControl({ heading: 110, pitch: 0 });
    expect(control?.yaw).toBeLessThan(-0.01);
  });
});
