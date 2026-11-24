import { describe, expect, it } from "vitest";
import { stockAero } from "./aero/stock";
import { add, length } from "./math";
import type { Pilot, PilotState } from "./providers";
import { simulate } from "./simulate";
import { munCraft } from "./test/fixtures";
import { stockSystem } from "./test/system";
import { conicPlaces, keplerPaths } from "./testing/keplerPaths";
import type { PredictionInput, PredictionVessel } from "./types";

const KERBIN_MU = 3_531_600_000_000;
const UT = 77_560;
const RADIUS = 600_000 + 100_000;
const SPEED = Math.sqrt(KERBIN_MU / RADIUS);

/* A station on a circular 100 km equatorial orbit of Kerbin, the craft's own, somewhere along it. */
const station = (meanAnomaly: number): PredictionVessel => ({
  name: "Station",
  about: "Kerbin",
  orbit: {
    sma: RADIUS,
    ecc: 0,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: meanAnomaly,
    epoch: UT,
  },
});

function input(picked: string, vessels: PredictionVessel[]): PredictionInput {
  return {
    ...munCraft(),
    system: {
      ...stockSystem(UT),
      ephemeris: conicPlaces(stockSystem(UT), vessels, 3_600),
    },
    start: {
      position: [RADIUS, 0, 0],
      velocity: [0, SPEED, 0],
      stage: 1,
    },
    plan: {
      steps: [{ id: "pick", kind: "target", inputs: { target: picked } }],
    },
    vessels,
  };
}

/* Coasts for a few minutes, keeping every state it is shown, with the target step reached from the start. */
async function seen(picked: string, vessels: PredictionVessel[]) {
  const states: PilotState[] = [];
  const pilot: Pilot = {
    id: "watching",
    flownByHand: false,
    begin: () => ({
      covers: new Set(["pick"]),
      reached: new Map([["pick", 0]]),
      events: [],
      error: undefined,
      get finished() {
        return (states.at(-1)?.t ?? 0) > 300;
      },
      step: (s) => {
        states.push(s);
        return { throttle: 0, holdFor: 10 };
      },
    }),
  };
  await simulate(input(picked, vessels), {
    paths: keplerPaths,
    aero: stockAero,
    pilot,
  });
  return states;
}

describe("another craft as the target", () => {
  it("places a picked craft on its orbit, on rails, and gives its orbit in the game's terms", async () => {
    const states = await seen("Station", [station(1)]);
    const targets = states.flatMap((s) =>
      s.target ? [{ s, t: s.target }] : [],
    );
    expect(targets.length).toBeGreaterThan(3);
    const first = targets[0];
    expect(first.t.kind).toBe("vessel");
    for (const { s, t } of targets) {
      /* On the craft's own circular orbit the station stays as far from Kerbin's centre, and as far from the craft. */
      expect(length(add(s.position, t.position)) / RADIUS).toBeCloseTo(1, 4);
      expect(t.distance / first.t.distance).toBeCloseTo(1, 3);
      expect(t.distance).toBeCloseTo(length(t.position), 6);
    }
    expect(first.t.orbit).toMatchObject({
      body: "Kerbin",
      apoapsis: 100_000,
      periapsis: 100_000,
    });
    expect(first.t.orbit?.period).toBeCloseTo(
      2 * Math.PI * Math.sqrt(RADIUS ** 3 / KERBIN_MU),
      3,
    );
  });

  it("answers no target for a name that is neither a body nor a known craft", async () => {
    const states = await seen("Nowhere", [station(1)]);
    expect(states.some((s) => s.target)).toBe(false);
  });

  it("still picks a body by its name, with that body's own orbit", async () => {
    const states = await seen("Mun", []);
    const target = states.find((s) => s.target)?.target;
    expect(target?.kind).toBe("body");
    expect(target?.orbit?.body).toBe("Kerbin");
  });
});
