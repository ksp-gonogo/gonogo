import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import { act, render, renderHook, waitFor } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";
import { useLandingModel } from "./useLandingModel";

/** A craft with an engine falling from a 250 km Kerbin orbit whose periapsis is 52 km under the surface, still above the air. */

const UT = 2_100;
const MU = 3.5316e12;
const RADIUS = 600_000;

interface Orbit {
  sma: number;
  ecc: number;
  meanMotion: number;
}

function orbitBetween(apoapsis: number, periapsis: number): Orbit {
  const sma = RADIUS + (apoapsis + periapsis) / 2;
  return {
    sma,
    ecc: (apoapsis - periapsis) / 2 / sma,
    meanMotion: Math.sqrt(MU / sma ** 3),
  };
}

const INTO_THE_SURFACE = orbitBetween(250_000, -52_000);
/** Dips into the air and out again, so the orbit itself never reaches the surface. */
const THROUGH_THE_AIR = orbitBetween(132_500, 24_600);

/** The mean anomaly at which the craft, on its way down from apoapsis, is `altitude` metres above sea level. */
function meanAnomalyDescendingAt(orbit: Orbit, altitude: number): number {
  const eccentric =
    2 * Math.PI - Math.acos((1 - (RADIUS + altitude) / orbit.sma) / orbit.ecc);
  return eccentric - orbit.ecc * Math.sin(eccentric);
}

/** Seconds the orbit takes from `altitude` on the way down to sea level, from Kepler's equation. */
function secondsToSeaLevelFrom(orbit: Orbit, altitude: number): number {
  return (
    (meanAnomalyDescendingAt(orbit, 0) -
      meanAnomalyDescendingAt(orbit, altitude)) /
    orbit.meanMotion
  );
}

/** Downward and whole speed on the orbit at `altitude`, on the way down. */
function speedsAt(orbit: Orbit, altitude: number) {
  const r = RADIUS + altitude;
  const speed = Math.sqrt(MU * (2 / r - 1 / orbit.sma));
  const across = Math.sqrt(MU * orbit.sma * (1 - orbit.ecc * orbit.ecc)) / r;
  return { speed, down: Math.sqrt(speed * speed - across * across) };
}

/** Where the craft is on the orbit `after` seconds past the instant it is at `altitude`, by solving Kepler's equation forward. */
function placeAfter(orbit: Orbit, altitude: number, after: number) {
  const mean =
    meanAnomalyDescendingAt(orbit, altitude) + orbit.meanMotion * after;
  let eccentric = mean;
  for (let i = 0; i < 30; i += 1) {
    eccentric -=
      (eccentric - orbit.ecc * Math.sin(eccentric) - mean) /
      (1 - orbit.ecc * Math.cos(eccentric));
  }
  return {
    ut: UT + after,
    x: orbit.sma * (Math.cos(eccentric) - orbit.ecc),
    y: orbit.sma * Math.sqrt(1 - orbit.ecc * orbit.ecc) * Math.sin(eccentric),
    z: 0,
    vx: 0,
    vy: 0,
    vz: 0,
  };
}

/** The game's propagation provider, answering with the craft's own conic over one period, as the stock one does. */
function coastFrom(orbit: Orbit, altitude: number) {
  const period = (2 * Math.PI) / orbit.meanMotion;
  const points = 256;
  return {
    solved: true,
    path: {
      solved: true,
      centreBodyIndex: 1,
      states: Array.from({ length: points }, (_, i) =>
        placeAfter(orbit, altitude, (i * period) / (points - 1)),
      ),
    },
  };
}

describe("LandingStatus falling toward Kerbin from above its atmosphere", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    stream = setupStreamFixture({ pinnedUt: UT, suspendFrames: true });
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
  });

  afterEach(async () => {
    /*
     * The widget asks for the craft's path when the descent arrives, and a timer
     * lets it ask again one second later. That is an update on real time, so it
     * is waited out here, while the tree is still mounted.
     */
    await act(() => new Promise((resolve) => setTimeout(resolve, 1000)));
    restoreResizeObserver();
  });

  function emitDescentAt(
    altitude: number,
    orbit = INTO_THE_SURFACE,
    availableThrust = 250,
  ) {
    const { speed, down } = speedsAt(orbit, altitude);
    stream.transport.setCommandHandler((command) =>
      command === "vessel.trajectory.fromLastKnown"
        ? coastFrom(orbit, altitude)
        : undefined,
    );
    stream.emit("trackingStation.bodies", {
      bodies: [
        {
          name: "Kerbin",
          index: 1,
          parentIndex: 0,
          radius: RADIUS,
          atmosphere: { depth: 70_000 },
          orbit: null,
        },
      ],
    });
    stream.emit("vessel.identity", {
      vesselId: "kerbal-x",
      name: "Kerbal X",
      vesselType: 0,
      situation: Situation.SubOrbital,
      parentBodyIndex: 1,
      launchUt: null,
    });
    stream.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 1,
        sma: orbit.sma,
        ecc: orbit.ecc,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: meanAnomalyDescendingAt(orbit, altitude),
        epoch: UT,
        mu: MU,
      },
      { quality: Quality.Loaded },
    );
    stream.emit("vessel.flight", {
      latitude: 0,
      longitude: 0,
      altitudeAsl: altitude,
      altitudeTerrain: altitude,
      verticalSpeed: -down,
      surfaceSpeed: speed,
      orbitalSpeed: speed,
      atmDensity: 0,
    });
    stream.emit("vessel.surface", {
      biome: "Water",
      landedAt: null,
      heightFromTerrain: altitude,
    });
    stream.emit("vessel.propulsion", {
      availableThrust,
      currentThrust: 0,
      totalMass: 13,
      dryMass: 6,
    });
    stream.emit("comms.delay", { source: 0, oneWaySeconds: 0 });
  }

  it.each([
    239_300, 132_800, 114_200,
  ])("counts down to the instant the orbit reaches sea level, from %i m", async (altitude) => {
    const { result } = renderHook(() => useLandingModel(), {
      wrapper: stream.Provider,
    });
    act(() => emitDescentAt(altitude));

    await waitFor(() =>
      expect(result.current.orbitImpactSeconds).not.toBeNull(),
    );
    expect(result.current.orbitImpactSeconds).toBeCloseTo(
      secondsToSeaLevelFrom(INTO_THE_SURFACE, altitude),
      0,
    );
    expect(result.current.noLandingVector).toBe(false);
    expect(result.current.solution.suicideBurnCountdown).toBeNull();
    expect(result.current.solution.ignitionAltitude).toBeNull();
  });

  it("heads the block with the time to impact and names no burn at 114 km", async () => {
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-fall" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-fall" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    act(() => emitDescentAt(114_200));
    await flushResizeObservers();

    await waitFor(() => expect(visibleText()).toContain("IMPACT ETA"));
    expect(visibleText()).toMatch(/3min 5[78]s\s*IMPACT ETA/);
    expect(visibleText()).not.toContain("NO LANDING VECTOR");
    expect(visibleText()).not.toContain("SUICIDE BURN");
    expect(visibleText()).not.toContain("IGNITE");
    expect(visibleText()).not.toContain("BEST-BURN IMPACT");
    await act(async () => {});
  });

  it("heads the block with a dash over the impact caption at 65 km when the craft has no engine and its orbit clears the surface", async () => {
    const { container } = render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-capsule" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent
              config={{}}
              id="land-capsule"
              w={14}
              h={24}
            />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    act(() => emitDescentAt(65_300, THROUGH_THE_AIR, 0));
    await flushResizeObservers();

    const hero = () =>
      [...container.querySelectorAll("[role=status]")].map((e) =>
        e.textContent?.trim(),
      );
    await waitFor(() => expect(hero()).toContain(`${NULL_DISPLAY}IMPACT ETA`));
    await act(async () => {});
  });
});
