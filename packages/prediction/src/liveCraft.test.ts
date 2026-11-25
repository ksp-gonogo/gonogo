import { LiveCraft } from "./liveCraft";
import { recordedCraft } from "./test/fixtures";

describe("the craft through a run", () => {
  it("weighs what the game weighed on the pad", () => {
    const mass = new LiveCraft(recordedCraft().craft).massProperties();
    expect(mass.mass).toBeCloseTo(6.3696, 3);
    expect(mass.dryMass).toBeCloseTo(2.3696, 3);
  });

  it("gives the mass working it out afresh gives, through every change to what it carries", () => {
    const live = new LiveCraft(recordedCraft().craft);
    const afresh = () => new LiveCraft(live).massProperties();
    const kept = live.massProperties();
    expect(kept).toEqual(afresh());

    live.adjust("ElectricCharge", -5);
    expect(live.massProperties()).toBe(kept);
    expect(live.massProperties()).toEqual(afresh());

    live.adjust("LiquidFuel", -10);
    expect(live.massProperties().mass).toBeLessThan(kept.mass);
    expect(live.massProperties()).toEqual(afresh());

    const tank = recordedCraft().craft.parts.find((p) =>
      p.resources.some((r) => r.name === "Oxidizer"),
    );
    live.drain(tank?.id ?? "", "Oxidizer", 3);
    expect(live.massProperties()).toEqual(afresh());

    live.fireStage();
    live.consume(live.burns(1, 0), 2);
    expect(live.massProperties()).toEqual(afresh());

    while (live.stage > 0) live.fireStage();
    expect(live.massProperties()).toEqual(afresh());
  });

  it("finds the stage Δv and burn time the game's own readout gave", () => {
    const live = new LiveCraft(recordedCraft().craft);
    const [stage] = live.remainingDv(1);
    /* The game: 3,103.0 m/s in vacuum, 2,424.2 m/s at sea level, 58.38 s. */
    expect(stage.dvVac).toBeCloseTo(3103, -1);
    expect(stage.dvActual).toBeCloseTo(2424.2, -1);
    expect(stage.burnTime).toBeCloseTo(58.38, 0);
    expect(stage.thrustVac).toBeCloseTo(215, 3);
    expect(stage.thrustActual).toBeCloseTo(167.97, 1);
    expect(stage.endMass).toBeCloseTo(2.3696, 3);
  });

  it("knows a stage still to fire releases a launch clamp, until that stage is fired", () => {
    const { craft } = recordedCraft();
    const held = {
      ...craft,
      parts: craft.parts.map((p) =>
        p.stage === 0 ? { ...p, launchClamp: true } : p,
      ),
    };
    const live = new LiveCraft(held);
    expect(live.clampsAhead).toBe(true);
    live.fireStage();
    live.fireStage();
    expect(live.clampsAhead).toBe(false);
    expect(new LiveCraft(craft).clampsAhead).toBe(false);
  });

  it("lights the engine on the first stage and arms the parachute on the last", () => {
    const live = new LiveCraft(recordedCraft().craft);
    expect(live.stage).toBe(2);
    expect(live.burns(1, 1)).toHaveLength(0);
    expect(live.enginesAhead).toBe(true);
    live.fireStage();
    expect(live.burns(1, 1)).toHaveLength(1);
    expect(live.enginesAhead).toBe(false);
    live.fireStage();
    live.updateParachutes(0.5, 5_000);
    expect(live.aeroParts().find((s) => s.part.parachute)?.parachute).toBe(
      "semi-deployed",
    );
    live.updateParachutes(0.9, 900);
    expect(live.aeroParts().find((s) => s.part.parachute)?.parachute).toBe(
      "deployed",
    );
  });

  it("runs an engine dry and no further", () => {
    const live = new LiveCraft(recordedCraft().craft);
    live.fireStage();
    for (let i = 0; i < 70 * 50; i++) live.consume(live.burns(1, 0), 0.02);
    expect(live.burns(1, 0)).toHaveLength(0);
    expect(live.massProperties().mass).toBeCloseTo(2.3696, 3);
  });
});
