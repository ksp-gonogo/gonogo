import { describe, expect, it } from "vitest";
import capture from "./__fixtures__/mun-low-pass-over-rising-ground.json";
import {
  type LaterStage,
  type SuicideBurnInputs,
  solveSuicideBurn,
} from "./solveLanding";

/*
 * A Kerbal X on a low pass over the Mun, as the game reported it: about
 * 557 m/s along the ground and 24 m/s down, over ground that rises some 250 m
 * between the craft and where a burn would stop it. Each mark is one instant of
 * the approach with the terrain track sent beside it, and `flownTerrain` is the
 * ground the craft then really passed over, by longitude along the equator.
 */
const { mu, bodyRadius, totalMass, stages, marks, flownTerrain } = capture;

const STAGING_PAUSE = 2;
const [first, ...rest] = stages;
const laterStages: LaterStage[] = rest.map((stage) => ({
  ...stage,
  pause: STAGING_PAUSE,
}));

type Mark = (typeof marks)[number];

function inputsAt(mark: Mark, terrain: boolean): SuicideBurnInputs {
  const under = mark.altitudeAsl - mark.altitudeTerrain;
  return {
    heightFromTerrain: mark.altitudeTerrain,
    altitudeAsl: mark.altitudeAsl,
    verticalSpeed: mark.verticalSpeed,
    surfaceSpeed: mark.surfaceSpeed,
    mu,
    bodyRadius,
    availableThrust: first.thrust,
    totalMass,
    exhaustVelocity: first.exhaustVelocity,
    burnoutMass: first.burnoutMass,
    laterStages,
    terrainAhead: terrain
      ? {
          distances: mark.groundTrackDistances,
          rises: mark.groundTrackElevations.map((height) => height - under),
        }
      : undefined,
  };
}

/** The real ground's height above sea level at a longitude, degrees. */
function flownGroundAt(longitude: number): number {
  const i = flownTerrain.findIndex(([at]) => at >= longitude);
  if (i <= 0) return flownTerrain[i === 0 ? 0 : flownTerrain.length - 1][1];
  const [from, low] = flownTerrain[i - 1];
  const [to, high] = flownTerrain[i];
  return low + ((longitude - from) / (to - from)) * (high - low);
}

/*
 * The burn flown a second way and over the real ground: plain x and y about the
 * body's centre in steps of two milliseconds, coasting until `igniteAt`, then
 * each stage at full thrust against the velocity with the staging pause between
 * them, until the craft stops or meets the ground.
 */
function flyOverRealGround(
  mark: Mark,
  igniteAt: number,
): { end: "stopped" | "ground"; speed: number; clearance: number } {
  const dt = 0.002;
  const down = -mark.verticalSpeed;
  let [x, y] = [0, bodyRadius + mark.altitudeAsl];
  let vx = Math.sqrt(mark.surfaceSpeed ** 2 - down ** 2);
  let vy = -down;
  const legs = [
    { thrust: 0, mass: totalMass, flow: 0, seconds: igniteAt },
    ...[{ ...first, startMass: totalMass }, ...rest].flatMap((stage, i) => [
      ...(i > 0
        ? [
            {
              thrust: 0,
              mass: stage.startMass,
              flow: 0,
              seconds: STAGING_PAUSE,
            },
          ]
        : []),
      {
        thrust: stage.thrust,
        mass: stage.startMass,
        flow: stage.thrust / stage.exhaustVelocity,
        seconds:
          (stage.startMass - stage.burnoutMass) /
          (stage.thrust / stage.exhaustVelocity),
      },
    ]),
  ];
  for (const leg of legs) {
    for (let t = 0; t < leg.seconds; t += dt) {
      const r = Math.hypot(x, y);
      const speed = Math.hypot(vx, vy);
      const longitude = mark.longitude + (Math.atan2(x, y) * 180) / Math.PI;
      const clearance = r - bodyRadius - flownGroundAt(longitude);
      if (clearance <= 0) return { end: "ground", speed, clearance };
      const push = leg.thrust / (leg.mass - leg.flow * t);
      if (push * dt >= speed) return { end: "stopped", speed: 0, clearance };
      vx += (-(mu * x) / r ** 3 - (push * vx) / speed) * dt;
      vy += (-(mu * y) / r ** 3 - (push * vy) / speed) * dt;
      x += vx * dt;
      y += vy * dt;
    }
  }
  throw new Error("the burn ran out of stages");
}

/** The marks close enough to the burn for the terrain track to resolve the ground the burn crosses. */
const closeMarks = marks.filter((mark) => mark.ut > 975);

describe("solveSuicideBurn: a low pass over rising ground", () => {
  it.each(
    closeMarks,
  )("the burn lit at the countdown from UT $ut stops above the real ground", (mark) => {
    const solved = solveSuicideBurn(inputsAt(mark, true));
    expect(solved.suicideBurnCountdown).not.toBeNull();
    const flown = flyOverRealGround(
      mark,
      solved.suicideBurnCountdown as number,
    );
    expect(flown.end).toBe("stopped");
    expect(flown.clearance).toBeLessThan(150);
  });

  it("the same burn timed over level ground meets the real ground at speed", () => {
    for (const mark of closeMarks) {
      const solved = solveSuicideBurn(inputsAt(mark, false));
      const flown = flyOverRealGround(
        mark,
        solved.suicideBurnCountdown as number,
      );
      expect(flown.end).toBe("ground");
      expect(flown.speed).toBeGreaterThan(200);
    }
  });

  it("keeps the ignition instant steady as the ground beneath the craft rises and falls", () => {
    const ignitions = marks.map(
      (mark) =>
        mark.ut +
        (solveSuicideBurn(inputsAt(mark, true)).suicideBurnCountdown as number),
    );
    const level = marks.map(
      (mark) =>
        mark.ut +
        (solveSuicideBurn(inputsAt(mark, false))
          .suicideBurnCountdown as number),
    );
    const spread = (uts: number[]) => Math.max(...uts) - Math.min(...uts);
    expect(spread(level)).toBeGreaterThan(40);
    expect(spread(ignitions)).toBeLessThan(10);
  });

  it("moves an older track back by the ground covered since it was sampled", () => {
    const mark = closeMarks[0];
    const fresh = inputsAt(mark, true);
    const horizontal = Math.sqrt(
      mark.surfaceSpeed ** 2 - mark.verticalSpeed ** 2,
    );
    const groundSpeed =
      (horizontal * bodyRadius) / (bodyRadius + mark.altitudeAsl);
    const older = solveSuicideBurn({
      ...fresh,
      terrainAhead: {
        distances: mark.groundTrackDistances.map((d) => d + 3 * groundSpeed),
        rises: fresh.terrainAhead?.rises ?? [],
        age: 3,
      },
    });
    const now = solveSuicideBurn(fresh);
    expect(older.suicideBurnCountdown).toBeCloseTo(
      now.suicideBurnCountdown as number,
      6,
    );
  });

  it("answers as it does over level ground when the track shows none rising", () => {
    const mark = closeMarks[0];
    const level = solveSuicideBurn(inputsAt(mark, false));
    const flat = solveSuicideBurn({
      ...inputsAt(mark, false),
      terrainAhead: { distances: [1000, 50000], rises: [0, 0] },
    });
    expect(flat.suicideBurnCountdown).toBeCloseTo(
      level.suicideBurnCountdown as number,
      3,
    );
    expect(flat.ignitionAltitude).toBeCloseTo(
      level.ignitionAltitude as number,
      1,
    );
    expect(flat.timeToImpact).toBe(level.timeToImpact);
    expect(flat.speedAtImpact).toBe(level.speedAtImpact);
  });
});
