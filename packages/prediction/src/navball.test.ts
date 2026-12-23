import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { type NavballSpeed, navballAt } from "./navball";
import { holdPilot } from "./pilot/holdPilot";
import { simulate } from "./simulate";
import { stockSystem } from "./test/system";
import { keplerPaths } from "./testing/keplerPaths";
import type { LiveHold, PredictionInput } from "./types";

const RADIUS = 600_000;
const MU = 3_531_600_000_000;

/** Kerbin's switch heights: 33 km going down and 36 km going up. */
const over = (heights: readonly number[], first: NavballSpeed) => {
  let navball: ReturnType<typeof navballAt> | undefined;
  return heights.map((height) => {
    navball = navballAt(navball, first, height * 1000, RADIUS);
    return navball.shown;
  });
};

describe("the speed the navball shows", () => {
  it("goes to surface speed below 33 km over Kerbin", () => {
    expect(over([80, 36, 33.1, 32.9, 5], "orbit")).toEqual([
      "orbit",
      "orbit",
      "orbit",
      "surface",
      "surface",
    ]);
  });

  it("goes to orbit speed above 36 km, and back only below 33", () => {
    expect(over([10, 34, 35.9, 36.1, 34, 32], "surface")).toEqual([
      "surface",
      "surface",
      "surface",
      "orbit",
      "orbit",
      "surface",
    ]);
  });

  it("keeps a speed picked by hand until the craft next crosses", () => {
    expect(over([80, 40, 32, 40], "surface")).toEqual([
      "surface",
      "surface",
      "surface",
      "orbit",
    ]);
    expect(over([20, 30, 37], "orbit")).toEqual(["orbit", "orbit", "orbit"]);
  });
});

/** A Mk1-3 pod alone, let down from an 85 km orbit to a periapsis of 30 km, with SAS on retrograde. */
async function descent(navball?: NavballSpeed) {
  const base: PredictionInput = JSON.parse(
    readFileSync(
      new URL("./__fixtures__/kerbal-x-mun.input.json", import.meta.url),
      "utf8",
    ),
  );
  const pod = base.craft.parts.find((p) => p.name === "mk1-3pod");
  if (!pod) throw new Error("the fixture craft has no pod");
  const from = RADIUS + 85_000;
  const to = RADIUS + 30_000;
  const speed = Math.sqrt((2 * MU * to) / (from * (from + to)));
  const hold: LiveHold = {
    attitude: { kind: "retrograde", frame: "orbit" },
    ...(navball ? { navball } : {}),
    changes: [],
  };
  const run = await simulate(
    {
      ...base,
      craft: {
        ...base.craft,
        rootPartId: pod.id,
        parts: [{ ...pod, parentId: null }],
      },
      models: [],
      system: stockSystem(77_560),
      start: {
        position: [from, 0, 0],
        velocity: [0, speed, 0],
        stage: 0,
        throttle: 0,
        hold,
      },
      plan: { steps: [] },
    },
    {
      paths: keplerPaths,
      aero: stockAero,
      pilot: holdPilot(hold, 0),
      maxTime: 3000,
    },
  );
  const { outcome } = run;
  if (outcome?.kind !== "impact")
    throw new Error(`no impact: ${run.error ?? outcome?.kind}`);
  return outcome;
}

describe("a pod falling from orbit with SAS on retrograde", () => {
  it("follows its speed over the ground once the navball does, and lands sooner and faster for it", async () => {
    const orbit = await descent();
    const switched = await descent("orbit");
    expect(orbit.speed).toBeLessThan(125);
    expect(switched.speed).toBeGreaterThan(140);
    expect(orbit.t - switched.t).toBeGreaterThan(20);
  });
});
