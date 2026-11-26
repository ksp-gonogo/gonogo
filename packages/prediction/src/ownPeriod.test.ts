import { stockAero } from "./aero/stock";
import { SolarSystem } from "./conic";
import { loadBodyPlaces } from "./ephemeris";
import { holdPilot } from "./pilot/holdPilot";
import { simulate } from "./simulate";
import { twoStageCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { conicPlaces, keplerPaths, keplerSource } from "./testing/keplerPaths";
import { planTransfer } from "./transfer";
import type { PredictionInput } from "./types";

const UT = 77_560;
const KERBIN_MU = 3_531_600_000_000;
const MUN_SMA = 12_000_000;
/** Four times Kerbin's parameter, so the Mun goes round in half the time. */
const OWN_MU = 4 * KERBIN_MU;
const periodAbout = (mu: number, sma = MUN_SMA) =>
  2 * Math.PI * Math.sqrt(sma ** 3 / mu);

/** The stock system with the Mun's orbit stating its own parameter, as one that counts the Mun's mass does. */
function withOwnMu(own: boolean) {
  const stock = stockSystem(UT);
  return {
    ...stock,
    bodies: stock.bodies.map((b) =>
      own && b.name === "Mun" && b.orbit
        ? { ...b, orbit: { ...b.orbit, mu: OWN_MU } }
        : b,
    ),
  };
}

const R = 700_000;
const circular = {
  pos: [R, 0, 0] as [number, number, number],
  vel: [0, Math.sqrt(KERBIN_MU / R), 0] as [number, number, number],
};

describe("a body whose orbit states its own parameter takes its period from it", () => {
  it("is placed at the spacing that period asks", async () => {
    const mun = withOwnMu(true).bodies.find((b) => b.name === "Mun");
    const pointsFor = async (own: boolean) => {
      let points = 0;
      await loadBodyPlaces(
        withOwnMu(own),
        {
          ...keplerSource,
          bodies: (ask, listed) => {
            if (ask.bodyIndex === mun?.index) points = ask.uts.length;
            return keplerSource.bodies(ask, listed);
          },
        },
        10 * periodAbout(KERBIN_MU),
      );
      return points;
    };
    expect(await pointsFor(false)).toBe(10 * 128 + 1);
    expect(await pointsFor(true)).toBe(20 * 128 + 1);
  });

  it("is searched for a transfer over one of its own orbits", async () => {
    const searchedTo = async (own: boolean) => {
      const system = withOwnMu(own);
      let until = 0;
      await planTransfer(
        new SolarSystem("Kerbin", system.bodies, UT, conicPlaces(system)),
        "Kerbin",
        circular,
        0,
        "Mun",
        30_000,
        0,
        async (_from, _state, _t, to) => {
          until = to;
          throw new Error("seen");
        },
      ).catch(() => undefined);
      return until;
    };
    expect((await searchedTo(false)) - (await searchedTo(true))).toBeCloseTo(
      periodAbout(KERBIN_MU) / 2,
      3,
    );
  });

  it("is given one of its own orbits for a run to coast to it", async () => {
    const endsAt = async (own: boolean) => {
      const hold = { changes: [] };
      const base = holdPilot(hold, 0);
      const input: PredictionInput = {
        ...twoStageCraft(),
        system: withOwnMu(own),
        start: {
          position: circular.pos,
          velocity: circular.vel,
          stage: 1,
          throttle: 0,
          hold,
        },
        plan: {
          steps: [{ id: "go", kind: "transfer", inputs: { to: "Mun" } }],
        },
      };
      const run = await simulate(input, {
        aero: stockAero,
        paths: keplerPaths,
        pilot: {
          id: "covers-the-transfer",
          begin: (...args) => {
            const flown = base.begin(...args);
            (flown.covers as Set<string>).add("go");
            return flown;
          },
        },
      });
      return run.outcome.t;
    };
    expect((await endsAt(false)) - (await endsAt(true))).toBeCloseTo(
      periodAbout(KERBIN_MU) / 2,
      -1,
    );
  });
});
