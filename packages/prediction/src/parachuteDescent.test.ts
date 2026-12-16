import { stockAero } from "./aero/stock";
import { simulate } from "./simulate";
import { parachuteHopCraft } from "./test/fixtures";
import { hopPilot } from "./test/hopPilot";

/*
 * The real craft fell at 5.6 to 5.8 m/s under its three open parachutes from
 * 800 m to the ground, on hops over three headings. Part open, with the craft
 * still falling nose first, they held it to 163 m/s at 2800 m.
 */
describe("a craft under its parachutes", () => {
  const fall = async (heading: number) => {
    const run = await simulate(
      { ...parachuteHopCraft(), plan: { steps: [] } },
      {
        aero: stockAero,
        pilot: hopPilot({ heading, pitch: 75, apoapsis: 5_000 }),
      },
    );
    const speedAt = (altitude: number) => {
      const below = run.samples.find(
        (s) => s.t > run.apex.t && s.flight.altitudeAsl < altitude,
      );
      if (!below) throw new Error(`never fell to ${altitude} m`);
      return below.flight.surfaceSpeed;
    };
    return { partOpen: speedAt(2_800), open: speedAt(600) };
  };

  it.each([
    180, 270,
  ])("falls as fast as the real craft did, hopping on heading %i", async (heading) => {
    const { partOpen, open } = await fall(heading);
    expect(open).toBeGreaterThan(5.2);
    expect(open).toBeLessThan(6.2);
    expect(Math.abs(partOpen - 163) / 163).toBeLessThan(0.08);
  });
});
