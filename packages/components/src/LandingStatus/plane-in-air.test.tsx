import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import {
  clearReckoners,
  type LiveRun,
  registerCoreReckoners,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { orbitLiveRun } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerLegacyReckoners } from "../test/legacyReckoners";
import { settlePathRequest } from "../test/settlePathRequest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";

settlePathRequest();

/** A jet flying nearly level 545 m over Kerbin's shores, read once a second. */

const UT = 5_000;
const MU = 3.5316e12;
const RADIUS = 600_000;
const ALTITUDE = 545;
const SPEED = 120;

/* The orbit of a craft at the top of its path at that height and speed, which runs into the ground seconds later. */
const APOAPSIS = RADIUS + ALTITUDE;
const SMA = 1 / (2 / APOAPSIS - SPEED ** 2 / MU);
const ORBIT = {
  referenceBodyIndex: 1,
  sma: SMA,
  ecc: APOAPSIS / SMA - 1,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: Math.PI,
  epoch: UT,
  mu: MU,
};

/** A run that has the craft fall freely from `UT` on, and reach the ground `impactIn` seconds later. */
function fallingRun(impactIn: number): LiveRun {
  const base = orbitLiveRun(ORBIT);
  return {
    ...base,
    stateAt: (ut) => {
      const state = base.stateAt(ut);
      return (
        state && {
          ...state,
          altitudeAsl: ALTITUDE - 4.9 * (ut - UT) ** 2,
          orbitalSpeed: SPEED,
        }
      );
    },
    figuresAt: (ut) => ({ verticalSpeed: -9.8 * (ut - UT) }),
    outcome: {
      kind: "impact",
      ut: UT + impactIn,
      latitude: 0,
      longitude: 0,
      speed: 100,
      bodyIndex: 1,
    },
  };
}

/** The game's propagation provider, answering with a straight drop through the surface ten seconds on. */
function coastIntoTheGround() {
  return {
    solved: true,
    path: {
      solved: true,
      centreBodyIndex: 1,
      states: Array.from({ length: 21 }, (_, i) => ({
        ut: UT + i,
        x: APOAPSIS - (ALTITUDE / 10) * i,
        y: 0,
        z: 0,
        vx: -ALTITUDE / 10,
        vy: 0,
        vz: 0,
      })),
    },
  };
}

describe("LandingStatus on a plane flying in the air", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    // The run an earlier test left is taken away here, with nothing mounted to redraw for it.
    setLiveRun(undefined);
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    clearReckoners();
    registerCoreReckoners();
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
  });

  afterEach(() => {
    restoreResizeObserver();
    clearReckoners();
    registerLegacyReckoners();
  });

  async function mountAt(ut: number) {
    stream = setupStreamFixture({ pinnedUt: ut, suspendFrames: true });
    stream.transport.setCommandHandler((command) =>
      command === "vessel.trajectory.fromLastKnown"
        ? coastIntoTheGround()
        : undefined,
    );
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-plane" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-plane" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
  }

  async function read(ut: number, verticalSpeed: number) {
    const meta = { validAt: ut, quality: Quality.Loaded };
    act(() => {
      stream.emit(
        "trackingStation.bodies",
        {
          bodies: [
            {
              name: "Kerbin",
              index: 1,
              parentIndex: 0,
              radius: RADIUS,
              hasAtmosphere: true,
              maxAtmosphere: 70_000,
              atmosphere: { depth: 70_000 },
              orbit: null,
            },
          ],
        },
        meta,
      );
      stream.emit(
        "vessel.identity",
        {
          vesselId: "jet",
          name: "Jet",
          vesselType: 0,
          situation: Situation.Flying,
          parentBodyIndex: 1,
          launchUt: null,
        },
        meta,
      );
      stream.emit("vessel.orbit", ORBIT, meta);
      stream.emit(
        "vessel.flight",
        {
          latitude: 0,
          longitude: 0,
          altitudeAsl: ALTITUDE,
          altitudeTerrain: ALTITUDE,
          verticalSpeed,
          surfaceSpeed: SPEED,
          orbitalSpeed: SPEED,
          atmDensity: 1.1,
        },
        meta,
      );
      stream.emit(
        "vessel.surface",
        { biome: "Shores", landedAt: null, heightFromTerrain: ALTITUDE },
        meta,
      );
      stream.emit(
        "vessel.propulsion",
        { availableThrust: 20, currentThrust: 7, totalMass: 3, dryMass: 2 },
        meta,
      );
      stream.emit("comms.delay", { source: 0, oneWaySeconds: 0 }, meta);
    });
    await flushResizeObservers();
    await act(async () => {});
  }

  it("shows the vertical speed last read, not the one a run from an older reading has", async () => {
    setLiveRun(fallingRun(11));
    await mountAt(UT + 7);
    await read(UT + 7, -2.6);
    expect(visibleText()).toMatch(/VERTICAL\s*2\.60/i);
    expect(visibleText()).not.toMatch(/68\.6/);
  });

  it.each([
    ["with no run", undefined],
    ["with a run that has it come down", fallingRun(11)],
  ])("gives no time to impact while the plane is not coming down, %s", async (_case, run) => {
    setLiveRun(run);
    await mountAt(UT);
    await read(UT, 0.5);
    /* The provider's answer is taken up a frame after it lands. */
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(visibleText()).not.toMatch(/orbit meets the surface/i);
    expect(visibleText()).not.toMatch(/impact/i);
    expect(visibleText()).toMatch(/no landing prediction/i);
  });
});
