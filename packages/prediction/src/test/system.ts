import { conicPlaces } from "../testing/keplerPaths";
import type {
  PredictionEphemeris,
  PredictionSystem,
  SystemBody,
} from "../types";

/** The Sun, Kerbin and the Mun with the figures a stock game sends in `trackingStation.bodies`. */
const STOCK_BODIES = (
  [
    {
      name: "Sun",
      radius: 261_600_000,
      mu: 1.1723327948324905e18,
      atmosphere: null,
    },
    {
      name: "Kerbin",
      parent: "Sun",
      radius: 600_000,
      mu: 3_531_600_000_000,
      soi: 84_159_286.47963049,
      atmosphere: { depth: 70_000 },
      rotationPeriod: 21_549.425183089825,
      initialRotation: 90,
      orbit: {
        sma: 13_599_840_256,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 3.14000010490417,
        epoch: 0,
      },
    },
    {
      name: "Mun",
      parent: "Kerbin",
      radius: 200_000,
      mu: 65_138_397_520.78069,
      soi: 2_429_559.1165647474,
      atmosphere: null,
      rotationPeriod: 138_984.37657447575,
      initialRotation: 230,
      orbit: {
        sma: 12_000_000,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 1.70000004768372,
        epoch: 0,
      },
    },
  ] as const satisfies readonly SystemBody[]
).map((body, index) => ({ ...body, index }));

/** Duna on its stock orbit, for a flight between planets. */
export const DUNA: SystemBody = {
  index: STOCK_BODIES.length,
  name: "Duna",
  parent: "Sun",
  radius: 320_000,
  mu: 301_363_211_975.098,
  soi: 47_921_949.369738,
  atmosphere: { depth: 50_000 },
  rotationPeriod: 65_517.859375,
  initialRotation: 90,
  orbit: {
    sma: 20_726_155_264,
    ecc: 0.051,
    inc: 0.06,
    lan: 135.5,
    argPe: 0,
    meanAnomalyAtEpoch: 3.14000010490417,
    epoch: 0,
  },
};

/** Minmus on its stock orbit, for a flight to a moon out of the plane the craft is parked in. */
export const MINMUS: SystemBody = {
  index: STOCK_BODIES.length,
  name: "Minmus",
  parent: "Kerbin",
  radius: 60_000,
  mu: 1_765_800_026.31247,
  soi: 2_247_428.3879023,
  rotationPeriod: 40_400,
  initialRotation: 230,
  orbit: {
    sma: 47_000_000,
    ecc: 0,
    inc: 6,
    lan: 78,
    argPe: 38,
    meanAnomalyAtEpoch: 0.9,
    epoch: 0,
  },
};

const placed = new Map<number, PredictionEphemeris>();

/**
 * The stock system at game time `ut`, with the stand-in provider's table of
 * where its bodies are, as a flight is given it by the provider.
 */
export const stockSystem = (ut = 0): PredictionSystem => {
  const system = { ut, bodies: STOCK_BODIES };
  let places = placed.get(ut);
  if (!places) {
    places = conicPlaces(system);
    placed.set(ut, places);
  }
  return { ...system, ephemeris: places };
};
