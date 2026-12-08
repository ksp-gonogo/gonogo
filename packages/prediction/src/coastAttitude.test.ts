import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import type { Vec3 } from "./math";
import { planPilot } from "./pilot/planPilot";
import type { Pilot } from "./providers";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { conicPlaces, keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput, PredictionSystem } from "./types";

const UT = 77_560;
const PROBE = "236635546";
const CHARGE = "ElectricCharge";

const input = (system: PredictionSystem): PredictionInput => ({
  ...munCraft(),
  system,
  plan: {
    steps: [
      { id: "up", kind: "launch", inputs: {} },
      { id: "orbit", kind: "reach-orbit", inputs: { body: "Kerbin" } },
      { id: "mun", kind: "transfer", inputs: { to: "Mun" } },
    ],
  },
});

/* A probe drawing from its batteries, with one fixed panel on its nose and four on its sides. */
const panelled = (flown: PredictionInput): PredictionInput => {
  const held = flown.craft.parts
    .flatMap((p) => p.resources)
    .filter((r) => r.name === CHARGE)
    .reduce((sum, r) => sum + r.maxAmount, 0);
  const draw = held / 2_000;
  const faces: Vec3[] = [
    [0, 1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, 0, 1],
    [0, 0, -1],
  ];
  return {
    ...flown,
    models: [
      {
        id: "test.power",
        resources: [
          { partId: PROBE, resource: CHARGE, perSecond: -draw },
          ...faces.map((normal) => ({
            partId: PROBE,
            resource: CHARGE,
            perSecond: draw * 4,
            when: { kind: "sunlit" as const },
            panel: { shape: "flat" as const, tracking: false, normal },
          })),
        ],
      },
    ],
  };
};

const fly = (flown: PredictionInput, pilot: Pilot) =>
  simulate(flown, { paths: keplerPaths, aero: stockAero, pilot });

/** The way the transfer burn points, on the run's axes. */
async function burnDirection(): Promise<Vec3> {
  const flown = input(stockSystem(UT));
  const plan = planPilot(flown.body, flown.system);
  let direction: Vec3 | undefined;
  await fly(flown, {
    ...plan,
    begin: (...args) => {
      const run = plan.begin(...args);
      const step = run.step.bind(run);
      run.step = async (state) => {
        const command = await step(state);
        if (command.throttle > 0 && command.attitude?.kind === "direction")
          direction ??= command.attitude.direction;
        return command;
      };
      return run;
    },
  });
  if (!direction) throw new Error("no transfer burn flown");
  return direction;
}

/** The stock system with Kerbin moved round its orbit so that the star lies the way `toward` does. */
function starToward(toward: Vec3): PredictionSystem {
  const stock = stockSystem(UT);
  const now = new SolarSystem("Kerbin", stock.bodies, UT, stock.ephemeris).star(
    "Kerbin",
    [0, 0, 0],
    0,
  );
  if (!now) throw new Error("no star");
  const turn =
    Math.atan2(toward[1], toward[0]) -
    Math.atan2(now.direction[1], now.direction[0]);
  const system = {
    ut: UT,
    bodies: stock.bodies.map((b) =>
      b.name === "Kerbin" && b.orbit
        ? {
            ...b,
            orbit: {
              ...b.orbit,
              meanAnomalyAtEpoch: b.orbit.meanAnomalyAtEpoch + turn,
            },
          }
        : b,
    ),
  };
  return { ...system, ephemeris: conicPlaces(system) };
}

describe("the charge predicted on the coast after a transfer burn", async () => {
  const burn = await burnDirection();
  const chargeBeforeCorrection = async (toStar: Vec3) => {
    const flown = panelled(input(starToward(toStar)));
    const run = await fly(flown, planPilot(flown.body, flown.system));
    /* The first correction burn turns the craft, which ends the coast this is about. */
    const turned = run.events.find((e) => e.text.includes("orrection burn"));
    if (!turned) throw new Error("no correction burn flown");
    const held = [...(run.resources ?? [])]
      .reverse()
      .find((r) => r.t < turned.t - 60)?.amounts[CHARGE];
    if (!held) throw new Error("no charge predicted");
    return held.current / held.max;
  };

  it("runs low when the burn ends pointing away from the star", async () => {
    expect(
      await chargeBeforeCorrection([-burn[0], -burn[1], -burn[2]]),
    ).toBeLessThan(0.1);
  });

  it("stays high when the burn ends pointing at the star", async () => {
    expect(await chargeBeforeCorrection(burn)).toBeGreaterThan(0.9);
  });
});
