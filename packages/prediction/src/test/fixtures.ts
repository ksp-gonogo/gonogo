import { readFileSync } from "node:fs";
import type { PredictionInput } from "../types";
import type { Hop } from "./hopPilot";

const load = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../__fixtures__/${name}`, import.meta.url), "utf8"),
  );

/** One second of the recorded flight, on a clock that starts at ignition. */
export interface RecordedSample {
  t: number;
  latitude: number;
  longitude: number;
  altitude: number;
  verticalSpeed: number;
  surfaceSpeed: number;
  mach: number;
  mass?: number;
  thrust?: number;
}

export interface RecordedFlight {
  samples: RecordedSample[];
  impact: { latitude: number; longitude: number; t: number };
  /** What a point-mass model predicted for this flight before it flew, where one was made. */
  earlier?: { lat: number; lon: number; flightTime: number };
}

/**
 * The craft a recorded flight flew, as the game streamed its parts at
 * lift-off, with each part's figures from the game's own part files, and the
 * air over the pad as that flight measured it. It carries no plan.
 */
export const recordedCraft = (): Omit<PredictionInput, "plan"> =>
  load("scripted-launch.input.json");

/** What that flight did, a sample a second, and where it came down. */
export const recordedFlight = (): RecordedFlight =>
  load("scripted-launch.flight.json");

/** A single-stage craft with four fixed fins and three parachutes, as the game streamed it on the pad, which its boot scripts hopped over several headings. */
export const parachuteHopCraft = (): Omit<PredictionInput, "plan"> =>
  load("parachute-hop.input.json");

/** One hop of that craft: what its script asked for, where it stood, and where it pointed each second of the burn. Roll is positive to the left, as the game gives it. */
export interface HopFlight extends Hop {
  launch: { latitude: number; longitude: number; altitude: number };
  attitude: { t: number; heading: number; pitch: number; roll: number }[];
}

export const parachuteHopFlights = (): HopFlight[] =>
  load("parachute-hop.flights.json").hops;

/** A fourth hop, of the same craft with its fins higher and turned round the tank: the craft it flew, what its script asked for, and where it touched down. */
export function highFinHop(): {
  craft: Omit<PredictionInput, "plan">;
  hop: Hop;
  touchdown: { latitude: number; longitude: number };
} {
  const { places, launch, touchdown, heading, pitch, apoapsis } = load(
    "parachute-hop.flights.json",
  ).highFins;
  const base = parachuteHopCraft();
  return {
    craft: {
      ...base,
      launch: { ...base.launch, ...launch },
      craft: {
        ...base.craft,
        parts: base.craft.parts.map((part, i) => ({ ...part, ...places[i] })),
      },
    },
    hop: { heading, pitch, apoapsis },
    touchdown,
  };
}

/** Great-circle distance in km between two points on a body of 600 km radius. */
export function kmBetween(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const rad = Math.PI / 180;
  const dLat = (b.latitude - a.latitude) * rad;
  const dLon = (b.longitude - a.longitude) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.latitude * rad) *
      Math.cos(b.latitude * rad) *
      Math.sin(dLon / 2) ** 2;
  return 1200 * Math.asin(Math.sqrt(h));
}

/** A second recorded flight's craft: two stages with a decoupler, which held its path through Mach 1. Built the same way, and never used to shape the model. */
export const twoStageCraft = (): Omit<PredictionInput, "plan"> =>
  load("two-stage.input.json");

/** What the second flight did, and where it came down. `staged` is the second stage press, in seconds from ignition. */
export const twoStageFlight = (): RecordedFlight & { staged: number } =>
  load("two-stage.flight.json");

/**
 * The second recorded flight's craft made able to land on the Mun: six times
 * the upper tank's propellant, three times the lower's, and twice the lower
 * engine's thrust to lift them. Not a craft the game flew.
 */
export function munCraft(): Omit<PredictionInput, "plan"> {
  const base = twoStageCraft();
  const scale: Record<string, number> = {
    fuelTankSmallFlat: 6,
    "fuelTank.long": 3,
  };
  return {
    ...base,
    craft: {
      ...base.craft,
      parts: base.craft.parts.map((part) => {
        const by = scale[part.name] ?? 1;
        return {
          ...part,
          resources: part.resources.map((r) => ({
            ...r,
            amount: r.amount * by,
            maxAmount: r.maxAmount * by,
          })),
          engine:
            part.engine && part.name === "liquidEngine2.v2"
              ? { ...part.engine, maxThrust: part.engine.maxThrust * 2 }
              : part.engine,
        };
      }),
    },
  };
}
