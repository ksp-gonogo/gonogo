import { stockAero } from "./aero/stock";
import { conjugate, multiply, rotate } from "./math";
import { predict } from "./predict";
import { recordedCraft } from "./test/fixtures";
import { planeCraft } from "./test/planeCraft";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { PredictionCraft } from "./types";

const RADIUS = 600_000;
const ALTITUDE = 1_000;
const SPEED = 120;

/** The test plane with a reaction wheel, in the frame the game reports a craft in flight: its root part unturned, nose along +Y and top along +Z. */
function planeInFlight(): PredictionCraft {
  const craft = planeCraft();
  const root = craft.parts.find((p) => p.id === craft.rootPartId);
  if (!root) throw new Error("the plane has no root part");
  const turn = conjugate(root.rotation);
  return {
    ...craft,
    parts: craft.parts.map((part) => ({
      ...part,
      position: rotate(turn, part.position),
      rotation: multiply(turn, part.rotation),
      ...(part.id === craft.rootPartId
        ? { reactionWheel: { pitch: 10, yaw: 10, roll: 10 } }
        : {}),
    })),
  };
}

describe("a plane flown on from level flight with SAS holding its nose", () => {
  it("is still flying two minutes later", async () => {
    const { ground: _ground, ...rest } = recordedCraft();
    const r = RADIUS + ALTITUDE;
    const turning = ((2 * Math.PI) / rest.body.rotationPeriod) * r;
    const answer = await predict(
      {
        ...rest,
        craft: planeInFlight(),
        system: stockSystem(0),
        plan: { steps: [] },
        start: {
          position: [r, 0, 0],
          velocity: [0, turning + SPEED, 0],
          stage: 0,
          throttle: 0.194,
          attitude: { heading: 90, pitch: 6.42, roll: 0 },
          hold: {
            attitude: { kind: "heading", heading: 90, pitch: 6.42 },
            changes: [],
          },
        },
      },
      { paths: keplerPaths, aero: stockAero, batches: 0, maxTime: 120 },
    );
    const run = answer?.runs[answer.centre];
    const last = run?.samples.at(-1);
    expect(run?.outcome.kind).not.toBe("impact");
    expect(last?.t).toBeGreaterThan(119);
    expect(last?.flight.altitudeAsl).toBeGreaterThan(ALTITUDE);
  });
});
