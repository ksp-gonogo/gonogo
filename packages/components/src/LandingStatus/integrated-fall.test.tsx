import {
  getBody,
  PerfBudget,
  registerStockBodies,
  solveSuicideBurn,
} from "@ksp-gonogo/core";
import { Quality, Situation, TrajectoryKind } from "@ksp-gonogo/sitrep-sdk";
import { act, renderHook, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { analyticHorizon, integratedHorizon } from "../fixtureBuilders";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { useLandingModel } from "./useLandingModel";

/** A craft falling to the Mun from 400 km up, pulled off the Mun's own gravity by another body all the way down. */

const UT = 5_000;
const MU = 65_138_397_520.78069;
const RADIUS = 200_000;
const HEIGHT = 400_000;
const ACROSS = 60;
const DOWN = 5;
/** What the other body adds, in m/s², a little under what Kerbin does there. */
const TIDE = 0.002;

type Point = readonly [x: number, y: number, vx: number, vy: number];

const accelerate = ([x, y, vx, vy]: Point, tide: number): Point => {
  const r = Math.hypot(x, y);
  const g = -MU / r ** 3;
  return [vx, vy, g * x + tide, g * y];
};
const moved = (p: Point, d: Point, h: number): Point => [
  p[0] + d[0] * h,
  p[1] + d[1] * h,
  p[2] + d[2] * h,
  p[3] + d[3] * h,
];

/** The fall a point a second until it is well under the ground, by fourth-order Runge-Kutta. */
function fallen(tide: number): Point[] {
  const points: Point[] = [[RADIUS + HEIGHT, 0, -DOWN, ACROSS]];
  for (;;) {
    const p = points[points.length - 1];
    if (Math.hypot(p[0], p[1]) < RADIUS - 5_000) return points;
    const a = accelerate(p, tide);
    const b = accelerate(moved(p, a, 0.5), tide);
    const c = accelerate(moved(p, b, 0.5), tide);
    const d = accelerate(moved(p, c, 1), tide);
    points.push([
      p[0] + (a[0] + 2 * b[0] + 2 * c[0] + d[0]) / 6,
      p[1] + (a[1] + 2 * b[1] + 2 * c[1] + d[1]) / 6,
      p[2] + (a[2] + 2 * b[2] + 2 * c[2] + d[2]) / 6,
      p[3] + (a[3] + 2 * b[3] + 2 * c[3] + d[3]) / 6,
    ]);
  }
}

const PULLED = fallen(TIDE);
/** Seconds the craft takes to the ground on the path it follows. */
const DOWN_AT = PULLED.findIndex(([x, y]) => Math.hypot(x, y) <= RADIUS);

registerStockBodies();
/** The Mun's day, seconds, and the craft's speed over the ground turning east beneath it. */
const DAY = getBody("Mun")?.rotationPeriod ?? Number.NaN;
const OVER_THE_GROUND = Math.hypot(
  ACROSS - (2 * Math.PI * (RADIUS + HEIGHT)) / DAY,
  DOWN,
);

const THRUST = 60;
const MASS = 4;

/** The same craft's burn solved under the Mun's gravity alone. */
const ALONE = solveSuicideBurn({
  heightFromTerrain: HEIGHT,
  altitudeAsl: HEIGHT,
  verticalSpeed: -DOWN,
  surfaceSpeed: OVER_THE_GROUND,
  mu: MU,
  bodyRadius: RADIUS,
  availableThrust: THRUST,
  totalMass: MASS,
  rotation: { period: DAY, latitude: 0, course: 90 },
});

describe("LandingStatus on a fall the game integrates", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let asks: number;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    stream = setupStreamFixture({ pinnedUt: UT, suspendFrames: true });
    asks = 0;
  });

  afterEach(async () => {
    /* A timer lets the widget ask again a second after an ask, which is an update on real time, so it is waited out while the tree is still mounted. */
    await act(() => new Promise((resolve) => setTimeout(resolve, 1000)));
  });

  function emitFall({
    integrated = true,
    answers = true,
    currentThrust = 0,
  } = {}) {
    stream.transport.setCommandHandler((command) => {
      if (command !== "vessel.trajectory.fromLastKnown") return undefined;
      asks += 1;
      if (!answers)
        return {
          solved: false,
          stillWorking: true,
          path: { solved: false, stillWorking: true, states: [] },
        };
      return {
        solved: true,
        path: {
          solved: true,
          kind: TrajectoryKind.Integrated,
          centreBodyIndex: 2,
          states: PULLED.filter((_, i) => i % 10 === 0).map(
            ([x, y, vx, vy], i) => ({
              ut: UT + i * 10,
              x,
              y,
              z: 0,
              vx,
              vy,
              vz: 0,
            }),
          ),
        },
      };
    });
    stream.emit("trackingStation.bodies", {
      bodies: [
        {
          name: "Mun",
          index: 2,
          parentIndex: 1,
          radius: RADIUS,
          atmosphere: null,
          orbit: null,
        },
      ],
    });
    stream.emit("vessel.identity", {
      vesselId: "lander",
      name: "Lander",
      vesselType: 0,
      situation: Situation.SubOrbital,
      parentBodyIndex: 2,
      launchUt: null,
    });
    const r = RADIUS + HEIGHT;
    const speed = Math.hypot(ACROSS, DOWN);
    const sma = 1 / (2 / r - (speed * speed) / MU);
    const ecc = Math.sqrt(1 - (r * ACROSS) ** 2 / (MU * sma));
    const eccentric = 2 * Math.PI - Math.acos((1 - r / sma) / ecc);
    stream.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 2,
        sma,
        ecc,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: eccentric - ecc * Math.sin(eccentric),
        epoch: UT,
        mu: MU,
        horizon: integrated ? integratedHorizon(UT + 60) : analyticHorizon(),
      },
      { quality: Quality.Loaded },
    );
    stream.emit("vessel.flight", {
      latitude: 0,
      longitude: 0,
      altitudeAsl: HEIGHT,
      altitudeTerrain: HEIGHT,
      verticalSpeed: -DOWN,
      surfaceSpeed: OVER_THE_GROUND,
      orbitalSpeed: speed,
      atmDensity: 0,
    });
    stream.emit("vessel.surface", {
      biome: "Midlands",
      landedAt: null,
      heightFromTerrain: HEIGHT,
    });
    stream.emit("vessel.propulsion", {
      availableThrust: THRUST,
      currentThrust,
      totalMass: MASS,
      dryMass: 1,
    });
    stream.emit("comms.delay", { source: 0, oneWaySeconds: 0 });
  }

  const mount = () =>
    renderHook(() => useLandingModel(), { wrapper: stream.Provider });

  it("counts down to the ground on the path the craft follows", async () => {
    const { result } = mount();
    act(() => emitFall());

    await waitFor(() =>
      expect(result.current.solution.timeToImpact).not.toBeNull(),
    );
    const { timeToImpact, suicideBurnCountdown } = result.current.solution;
    expect(Math.abs((timeToImpact ?? 0) - DOWN_AT)).toBeLessThan(1.5);
    /* The other body's pull is worth far more than the figure is good to. */
    expect(Math.abs((ALONE.timeToImpact ?? 0) - DOWN_AT)).toBeGreaterThan(5);
    const slack = (ALONE.timeToImpact ?? 0) - (ALONE.suicideBurnCountdown ?? 0);
    expect(
      Math.abs(DOWN_AT - (suicideBurnCountdown ?? 0) - slack),
    ).toBeLessThan(2);
  });

  it("names no moment to burn while the path is still to come", async () => {
    const { result } = mount();
    act(() => emitFall({ answers: false }));

    await waitFor(() => expect(asks).toBeGreaterThan(0));
    await act(async () => {});
    expect(result.current.solution.state).not.toBe("not-descending");
    expect(result.current.solution.timeToImpact).toBeNull();
    expect(result.current.solution.suicideBurnCountdown).toBeNull();
  });

  it("solves what is left of the fall itself once the engines are lit", async () => {
    const { result } = mount();
    act(() => emitFall({ currentThrust: THRUST }));

    await waitFor(() =>
      expect(result.current.solution.timeToImpact).not.toBeNull(),
    );
    expect(result.current.solution.timeToImpact).toBeCloseTo(
      ALONE.timeToImpact ?? 0,
      3,
    );
  });

  it("leaves a conic's fall to the solve and asks for no path", async () => {
    const { result } = mount();
    act(() => emitFall({ integrated: false }));

    await waitFor(() =>
      expect(result.current.solution.timeToImpact).not.toBeNull(),
    );
    expect(result.current.solution.timeToImpact).toBeCloseTo(
      ALONE.timeToImpact ?? 0,
      3,
    );
    expect(asks).toBe(0);
  });
});
