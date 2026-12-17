import { stockAero } from "./aero/stock";
import { simulate } from "./simulate";
import { parachuteHopCraft, parachuteHopFlights } from "./test/fixtures";
import { hopPilot } from "./test/hopPilot";

/** The degrees from one angle to another the short way round. */
const apart = (a: number, b: number) =>
  Math.abs(((((a - b + 180) % 360) + 360) % 360) - 180);

/*
 * The craft stands with its underside to the north, so a script rolls it as it
 * tips over, by half a turn on the hop south. Five seconds in it has rolled.
 * The air then overpowers its controls, and it keeps what is left of the roll
 * and drifts off its heading for the rest of the burn.
 */
describe("a craft steered by a script", () => {
  it.each(
    parachuteHopFlights().map((flown) => [flown.heading, flown] as const),
  )("points where the real craft did each second of the burn, on heading %i", async (_, flown) => {
    const craft = parachuteHopCraft();
    const run = await simulate(
      {
        ...craft,
        launch: { ...craft.launch, ...flown.launch },
        plan: { steps: [] },
      },
      { aero: stockAero, pilot: hopPilot(flown) },
    );
    const off = flown.attitude.flatMap((real) => {
      const at = run.samples.find((s) => s.t > real.t - 0.01);
      if (!at) throw new Error(`no sample at ${real.t} s`);
      const { heading, pitch, roll } = at.attitude;
      const far = {
        t: real.t,
        heading: apart(heading, real.heading),
        pitch: Math.abs(pitch - real.pitch),
        roll: apart(roll, -real.roll),
      };
      const rolling = real.t < 5;
      return (rolling || (far.heading < 4 && far.roll < 5)) &&
        far.pitch < (rolling ? 5 : 2) &&
        far.roll < 30
        ? []
        : [far];
    });
    expect(off).toEqual([]);
  });
});
