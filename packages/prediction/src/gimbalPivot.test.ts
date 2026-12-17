import { stockAero } from "./aero/stock";
import { LiveCraft } from "./liveCraft";
import type { Vec3 } from "./math";
import { simulate } from "./simulate";
import { parachuteHopCraft } from "./test/fixtures";
import { hopPilot } from "./test/hopPilot";

/*
 * A gimbal turns its nozzle about a pivot, and the thrust swings about that
 * point. The pivot's distance from the craft's centre of mass is the arm the
 * engine steers with, however far below it the nozzle hangs. With no reaction
 * wheel the engine alone tips the craft off the pad.
 */
describe("an engine on a gimbal", () => {
  /** Degrees the craft has tipped two seconds after its engine lit, with the gimbal at `pivot`. */
  const tipped = async (pivot: Vec3 | undefined) => {
    const craft = parachuteHopCraft();
    const run = await simulate(
      {
        ...craft,
        craft: {
          ...craft.craft,
          parts: craft.craft.parts.map((p) => ({
            ...p,
            reactionWheel: undefined,
            engine: p.engine && { ...p.engine, gimbalPosition: pivot },
          })),
        },
        plan: { steps: [] },
      },
      {
        aero: stockAero,
        pilot: hopPilot({ heading: 270, pitch: 75, apoapsis: 5_000 }),
      },
    );
    const at = run.samples.find((s) => s.t >= 2);
    if (!at) throw new Error("no sample at 2 s");
    return 90 - at.attitude.pitch;
  };

  it("cannot tip the craft when its pivot is at the centre of mass", async () => {
    const { craft } = parachuteHopCraft();
    const engine = craft.parts.find((p) => p.engine);
    if (!engine) throw new Error("the craft has no engine");
    const height = new LiveCraft(craft).massProperties().centreOfMass[1];
    const pivot: Vec3 = [0, height - engine.position[1], 0];
    expect(Math.abs(await tipped(pivot))).toBeLessThan(2);
  });

  it("tips the craft from where its thrust acts when the pivot is not known", async () => {
    expect(await tipped(undefined)).toBeGreaterThan(5);
  });
});
