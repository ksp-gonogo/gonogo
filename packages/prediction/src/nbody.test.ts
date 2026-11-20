import { stockAero } from "./aero/stock";
import { coast, gravityOf, SolarSystem } from "./conic";
import { length, sub, type Vec3 } from "./math";
import { planPilot } from "./pilot/planPilot";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import type { PlanStep, PredictionInput } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const UT = 77_560;
const system = stockSystem(UT);
const everyBody = {
  kind: "n-body" as const,
  bodies: system.bodies.map((b) => ({ name: b.name, mu: b.mu })),
};

describe("a coast under every body's pull", () => {
  const flat = new SolarSystem("Kerbin", system.bodies, UT);

  it("is the two-body coast, to within ten metres over five and a half hours, with Kerbin the only mass", () => {
    const alone = flat.under({
      kind: "n-body",
      bodies: [{ name: "Kerbin", mu: KERBIN_MU }],
    });
    expect(alone.nbody).toBe(true);
    /* The transfer orbit from an 80 km circle out to the Mun's distance. */
    const s = {
      pos: [680_000, 0, 0] as Vec3,
      vel: [0, 2278.94 + 856.36, 0] as Vec3,
    };
    for (const dt of [1_000, 10_000, 20_000]) {
      const kepler = coast(s, KERBIN_MU, dt);
      const pulled = alone.coast(s, "Kerbin", 0, dt);
      expect(length(sub(kepler.pos, pulled.pos))).toBeLessThan(10);
    }
  });

  it("keeps the Mun on its circle about Kerbin, moving as both masses together hold it", () => {
    const pulled = flat.under(everyBody);
    for (const t of [0, 20_000, 86_400]) {
      const mun = pulled.stateAbout("Mun", t);
      expect(Math.abs(length(mun?.pos ?? [0, 0, 0]) - 12_000_000)).toBeLessThan(
        5_000,
      );
    }
  });

  it("is the same set of paths for every run of a prediction", () => {
    const a = flat.under(everyBody).stateAbout("Mun", 5_000);
    const b = new SolarSystem("Kerbin", system.bodies, UT)
      .under(everyBody)
      .stateAbout("Mun", 5_000);
    expect(a).toEqual(b);
  });
});

describe("a transfer to the Mun under every body's pull", () => {
  const steps: PlanStep[] = [
    {
      id: "up",
      kind: "launch",
      inputs: { heading: 90, clearAltitude: 10_000 },
    },
    {
      id: "orbit",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: 80_000 },
    },
    {
      id: "mun",
      kind: "transfer",
      inputs: { to: "Mun", arrivalPeriapsis: 30_000 },
    },
  ];
  const fly = (input: PredictionInput) =>
    simulate(input, {
      aero: stockAero,
      pilot: planPilot(input.body, input.system, gravityOf(input)),
    });

  it("aims the 30 km arrival on the path it will fly, and arrives within a kilometre of it", async () => {
    const run = await fly({
      ...munCraft(),
      system,
      plan: { steps },
      models: [{ id: "test.gravity", gravity: everyBody }],
    });
    expect(run.arrival?.body).toBe("Mun");
    expect(Math.abs((run.arrival?.periapsis ?? 0) - 30_000)).toBeLessThan(
      1_000,
    );
  }, 60_000);

  it("flies on patched conics, exactly as without one, when no model gives gravity", async () => {
    const plain = await fly({ ...munCraft(), system, plan: { steps } });
    const empty = await fly({
      ...munCraft(),
      system,
      plan: { steps },
      models: [{ id: "test.nothing" }],
    });
    expect(empty.arrival).toEqual(plain.arrival);
    expect(empty.events).toEqual(plain.events);
  }, 60_000);
});
