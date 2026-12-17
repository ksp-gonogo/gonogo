import { stockAero } from "./aero/stock";
import { simulate } from "./simulate";
import {
  highFinHop,
  kmBetween,
  parachuteHopCraft,
  parachuteHopFlights,
} from "./test/fixtures";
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

describe("a hop a script flew with the craft's controls at their stops", () => {
  /* Where each real craft came down: metres from its pad, and the bearing there. */
  it.each([
    [270, 14_310, 264],
    [180, 10_317, 185],
    [240, 3_484, 241],
  ])("comes down within 600 m of where the real craft did, on heading %i", async (heading, range, bearing) => {
    const flown = parachuteHopFlights().find((h) => h.heading === heading);
    if (!flown) throw new Error("no such hop");
    const craft = parachuteHopCraft();
    const { latitude, longitude } = flown.launch;
    const run = await simulate(
      {
        ...craft,
        launch: { ...craft.launch, ...flown.launch },
        plan: { steps: [] },
      },
      { aero: stockAero, pilot: hopPilot(flown) },
    );
    if (run.outcome.kind !== "impact") throw new Error("it never came down");
    const degrees = (range / 600_000) * (180 / Math.PI);
    const turn = (bearing * Math.PI) / 180;
    const touchdown = {
      latitude: latitude + degrees * Math.cos(turn),
      longitude: longitude + degrees * Math.sin(turn),
    };
    expect(kmBetween(run.outcome, touchdown)).toBeLessThan(0.6);
  });
});

describe("a hop a script flew within what the craft's controls can hold", () => {
  it("comes down within 500 m of where the real craft did", async () => {
    const { craft, hop, touchdown } = highFinHop();
    const run = await simulate(
      { ...craft, plan: { steps: [] } },
      { aero: stockAero, pilot: hopPilot(hop) },
    );
    if (run.outcome.kind !== "impact") throw new Error("it never came down");
    expect(kmBetween(run.outcome, touchdown)).toBeLessThan(0.5);
  });
});
