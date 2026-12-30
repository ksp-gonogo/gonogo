import { stockAero } from "./aero/stock";
import { inRunFrame } from "./frame";
import { LiveCraft } from "./liveCraft";
import { predict } from "./predict";
import { simulate } from "./simulate";
import { recordedCraft } from "./test/fixtures";
import { hopPilot } from "./test/hopPilot";
import { RAPIER_JET, RAPIER_ROCKET, withRapier } from "./test/rapier";
import type { PartEngine } from "./types";

const G0 = 9.80665;
const GROUND = { density: 1.225, mach: 0 };
const SPACE = { density: 0, mach: 0 };
/** Tonnes a unit of liquid fuel or of oxidizer weighs. */
const DENSITY = 0.005;

const craft = (switches = true) => withRapier(recordedCraft().craft, switches);

/** The craft with its engine alight and, where it breathes air, at full thrust. */
function lit(switches = true): LiveCraft {
  const live = new LiveCraft(craft(switches));
  live.fireStage();
  live.spool(1, 10);
  return live;
}
const thrust = (live: LiveCraft, pressureAtm: number, air = GROUND) =>
  live.burns(1, pressureAtm, air).reduce((sum, b) => sum + b.thrust, 0);
const empty = (live: LiveCraft, resource: string) =>
  live.adjust(resource, -live.amountOf(resource));

describe("an engine that changes from breathing air to its own oxidizer", () => {
  it("breathes air on the ground, and burns its oxidizer at full thrust once the air is too thin", () => {
    const live = lit();
    live.switchModes(GROUND);
    expect(thrust(live, 1)).toBeCloseTo(105, 6);
    live.switchModes(SPACE);
    expect(thrust(live, 0, SPACE)).toBeCloseTo(180, 6);
    const [burn] = live.burns(1, 0, SPACE);
    expect(burn.part.engine).toBe(RAPIER_ROCKET);
    expect(burn.massFlow).toBeCloseTo(180 / (305 * G0), 9);
    const oxidizer = live.amountOf("Oxidizer");
    live.consume([burn], 1);
    expect(live.amountOf("Oxidizer")).toBeLessThan(oxidizer);
  });

  it("changes as the air cuts its flow under the share the game puts it out at, and not before", () => {
    /* At rest the flow follows the density alone, which the part file has at 0.09 of full for a density of 0.018. */
    const live = lit();
    live.switchModes({ density: 0.018 * 1.225, mach: 0 });
    expect(live.modeVersion).toBe(0);
    live.switchModes({ density: 0.01 * 1.225, mach: 0 });
    expect(live.modeVersion).toBe(1);
  });

  it("keeps burning its oxidizer back in thick air, and breathes again only once that is gone", () => {
    const live = lit();
    live.switchModes(SPACE);
    live.switchModes(GROUND);
    expect(thrust(live, 0)).toBeCloseTo(180, 6);
    empty(live, "Oxidizer");
    live.switchModes(SPACE);
    expect(live.modeVersion).toBe(1);
    live.switchModes(GROUND);
    expect(live.modeVersion).toBe(2);
    expect(thrust(live, 1)).toBe(0);
    live.spool(1, 1);
    expect(thrust(live, 1)).toBeCloseTo(105 * 0.2, 6);
  });

  it("stays as it is with no oxidizer to change to, before it is lit, and where only the player changes it", () => {
    const dry = lit();
    empty(dry, "Oxidizer");
    const unlit = new LiveCraft(craft());
    const byHand = lit(false);
    for (const live of [dry, unlit, byHand]) {
      live.switchModes(SPACE);
      expect(live.modeVersion).toBe(0);
    }
    expect(thrust(byHand, 0, SPACE)).toBe(0);
  });

  it("counts the oxidizer among what it can burn once it has changed", () => {
    const live = lit();
    const fuel = live.amountOf("LiquidFuel") * DENSITY;
    expect(live.litPropellantMass()).toBeCloseTo(fuel, 9);
    live.switchModes(SPACE);
    expect(live.litPropellantMass()).toBeCloseTo(
      fuel + live.amountOf("Oxidizer") * DENSITY,
      9,
    );
  });

  it("has both its modes turned into the run's frame", () => {
    const tilted: PartEngine = {
      ...RAPIER_ROCKET,
      thrustPosition: [0, -1, 0.5],
    };
    const source = craft();
    const turned = inRunFrame({
      ...source,
      parts: source.parts.map((p) =>
        p.engine ? { ...p, engine: tilted, otherMode: tilted } : p,
      ),
    }).parts.find((p) => p.engine);
    expect(turned?.otherMode).toEqual(turned?.engine);
    expect(turned?.otherMode?.thrustPosition).not.toEqual([0, -1, 0.5]);
  });
});

describe("the Δv left with an engine of two modes, worked by hand", () => {
  const { mass } = lit().massProperties();
  /* 360 units of liquid fuel and 440 of oxidizer, which the rocket burns 9 to 11, so both run out together. */
  const asJet = 3200 * G0 * Math.log(mass / (mass - 360 * DENSITY));
  const asRocket = 305 * G0 * Math.log(mass / (mass - 800 * DENSITY));
  const total = (live: LiveCraft) =>
    live.remainingDv(0).reduce((sum, row) => sum + row.dvVac, 0);

  it("is the rocket's before it is lit, while the jet stands idle and once it has changed", () => {
    expect(total(new LiveCraft(craft()))).toBeCloseTo(asRocket, 0);
    const idle = new LiveCraft(craft());
    idle.fireStage();
    expect(total(idle)).toBeCloseTo(asRocket, 0);
    expect(idle.modeVersion).toBe(0);
    const changed = lit();
    changed.switchModes(SPACE);
    expect(total(changed)).toBeCloseTo(asRocket, 0);
  });

  it("is the jet's while it breathes air, and nothing for a jet standing idle that only the player changes", () => {
    expect(total(lit())).toBeCloseTo(asJet, 0);
    const byHand = new LiveCraft(craft(false));
    byHand.fireStage();
    expect(total(byHand)).toBe(0);
  });

  it("is the jet's for one that answers the throttle at once, which is never still building thrust", () => {
    const source = craft();
    const live = new LiveCraft({
      ...source,
      parts: source.parts.map((p) =>
        p.engine
          ? { ...p, engine: { ...RAPIER_JET, accelerationSpeed: undefined } }
          : p,
      ),
    });
    live.fireStage();
    expect(total(live)).toBeCloseTo(asJet, 0);
  });

  it("goes on in the other mode where the first runs out of a fuel of its own", () => {
    const source = craft();
    const live = new LiveCraft({
      ...source,
      parts: source.parts.map((p) =>
        p.engine
          ? {
              ...p,
              resources: [
                {
                  name: "Kerosene",
                  amount: 100,
                  maxAmount: 100,
                  density: DENSITY,
                },
              ],
              engine: {
                ...RAPIER_JET,
                propellants: [{ name: "Kerosene", ratio: 1 }],
                accelerationSpeed: undefined,
              },
            }
          : p,
      ),
    });
    live.fireStage();
    const start = mass + 100 * DENSITY;
    expect(total(live)).toBeCloseTo(
      3200 * G0 * Math.log(start / mass) + asRocket,
      0,
    );
  });
});

describe("a flight on an engine of two modes", () => {
  const input = (switches: boolean) => ({
    ...recordedCraft(),
    craft: craft(switches),
    plan: { steps: [] },
  });
  const fly = (switches: boolean) =>
    simulate(input(switches), {
      aero: stockAero,
      pilot: hopPilot({ heading: 90, pitch: 85, apoapsis: 90_000 }),
    });
  const oxidizer = (s: Awaited<ReturnType<typeof fly>>["samples"][number]) =>
    s.resources?.Oxidizer?.current ?? Number.NaN;

  it("climbs on the air, then on its oxidizer above it, and out of the atmosphere", async () => {
    const { samples, apex } = await fly(true);
    const low = samples.filter(
      (s) => s.t > 5 && s.flight.altitudeAsl < 10_000 && s.t < apex.t,
    );
    expect(low.length).toBeGreaterThan(5);
    for (const s of low) expect(oxidizer(s)).toBe(440);
    expect(samples.some((s) => oxidizer(s) < 400)).toBe(true);
    expect(apex.altitude).toBeGreaterThan(70_000);
  });

  it("never touches its oxidizer where only the player changes the mode", async () => {
    const { samples, apex } = await fly(false);
    expect(samples.every((s) => oxidizer(s) === 440)).toBe(true);
    expect(apex.altitude).toBeLessThan(70_000);
  });

  it("is said to assume the intakes give air enough, whichever mode it starts in", async () => {
    const started = input(true);
    const rocketFirst = {
      ...started,
      craft: {
        ...started.craft,
        parts: started.craft.parts.map((p) =>
          p.engine ? { ...p, engine: p.otherMode, otherMode: p.engine } : p,
        ),
      },
    };
    const prediction = await predict(rocketFirst, { batches: 1 });
    expect(prediction?.gaps).toContain("intake-air");
  });
});
