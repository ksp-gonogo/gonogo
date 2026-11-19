import { length } from "../math";
import type { AirFlow } from "../providers";
import { recordedCraft } from "../test/fixtures";
import { stockAero } from "./stock";

const craft = recordedCraft().craft;
const states = craft.parts.map((part) => ({
  part,
  parachute: part.parachute ? ("stowed" as const) : undefined,
}));
const masses = craft.parts.map(
  (p) => p.dryMass + p.resources.reduce((s, r) => s + r.amount * r.density, 0),
);

const flow = (velocity: [number, number, number], mach: number): AirFlow => ({
  velocity,
  angularVelocity: [0, 0, 0],
  centreOfMass: [0, -2.6, 0],
  density: 1,
  pressure: 90,
  mach,
  partMass: masses,
});

describe("stock aero", () => {
  it("gives the stack a head-on drag area near the one its recorded flight showed", () => {
    /*
     * Nose first at 150 m/s in air of 1 kg/m³: 11.25 kPa of dynamic pressure.
     * The flight's own climb, before it turned, was worked back to about
     * 0.68 m² of drag area for this stack.
     */
    const loads = stockAero.configure(states).loads(flow([0, 150, 0], 0.45));
    const area = -(loads?.force[1] ?? 0) / 11.25;
    expect(area).toBeGreaterThan(0.6);
    expect(area).toBeLessThan(0.9);
  });

  it("pushes straight back, with no turning, on a symmetric craft flying nose first", () => {
    const loads = stockAero.configure(states).loads(flow([0, 300, 0], 0.9));
    expect(Math.abs(loads?.force[0] ?? 1)).toBeLessThan(1e-6);
    expect(Math.abs(loads?.force[2] ?? 1)).toBeLessThan(1e-6);
    expect(length(loads?.torque ?? [1, 1, 1])).toBeLessThan(1e-6);
  });

  it("hides a face a stacked neighbour covers", () => {
    const tank = craft.parts.find((p) => p.name === "fuelTank.long");
    if (!tank) throw new Error("no tank in the fixture");
    const alone = stockAero
      .configure([{ part: { ...tank, stackAttachments: [] } }])
      .loads({ ...flow([0, 150, 0], 0.45), partMass: [4.5] });
    const stacked = stockAero
      .configure(states.filter((s) => !s.part.liftingSurface))
      .loads({
        ...flow([0, 150, 0], 0.45),
        partMass: masses.slice(0, 5),
      });
    /* The whole five-part stack drags less than its tank would flying alone with both ends bare. */
    expect(-(stacked?.force[1] ?? 0)).toBeLessThan(-(alone?.force[1] ?? 0));
  });

  it("lifts the craft across its path when it flies at an angle, and drags it more", () => {
    const config = stockAero.configure(states);
    const straight = config.loads(flow([0, 300, 0], 0.9));
    const sine = Math.sin((10 * Math.PI) / 180);
    const cosine = Math.cos((10 * Math.PI) / 180);
    const angled = config.loads(flow([300 * sine, 300 * cosine, 0], 0.9));
    /* Air arriving from +X pushes the craft toward -X. */
    expect(angled?.force[0] ?? 0).toBeLessThan(-5);
    expect(-(angled?.force[1] ?? 0)).toBeGreaterThan(
      -(straight?.force[1] ?? 0),
    );
  });

  it("opens far more drag with a parachute out", () => {
    const stowed = stockAero.configure(states).loads(flow([0, -60, 0], 0.18));
    const open = stockAero
      .configure(
        states.map((s) =>
          s.part.parachute ? { ...s, parachute: "deployed" as const } : s,
        ),
      )
      .loads(flow([0, -60, 0], 0.18));
    expect(open?.force[1] ?? 0).toBeGreaterThan(20 * (stowed?.force[1] ?? 0));
  });
});
