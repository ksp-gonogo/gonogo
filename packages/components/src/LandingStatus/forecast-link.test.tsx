import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import {
  clearReckoners,
  type LiveRun,
  type LiveRunDelay,
  registerCoreReckoners,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { orbitLiveRun } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerLegacyReckoners } from "../test/legacyReckoners";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";

/** The prediction's route home is for the craft's present, which the command centre has not heard yet, so it never says whether there is a link. */

const UT = 100;
const MU = 6.5138398e10;
const ORBIT = {
  referenceBodyIndex: 2,
  sma: 250_000,
  ecc: 0.3,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 4,
  epoch: UT,
  mu: MU,
};

describe("LandingStatus when the predicted route home differs from the link heard", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    clearReckoners();
    registerCoreReckoners();
    stream = setupStreamFixture({ pinnedUt: UT, suspendFrames: true });
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
  });

  afterEach(() => {
    act(() => setLiveRun(undefined));
    clearReckoners();
    registerLegacyReckoners();
    restoreResizeObserver();
  });

  async function shown(heard: number | null, predicted: LiveRunDelay) {
    const run: LiveRun = {
      ...orbitLiveRun(ORBIT),
      delayAt: () => predicted,
    };
    setLiveRun(run);
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-route" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-route" w={8} h={12} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    act(() => {
      stream.emit("trackingStation.bodies", {
        bodies: [
          {
            name: "Mun",
            index: 2,
            parentIndex: 1,
            radius: 200_000,
            gravParameter: MU,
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
      stream.emit("vessel.orbit", ORBIT, { quality: Quality.Loaded });
      stream.emit("vessel.flight", {
        latitude: 0,
        longitude: 0,
        altitudeAsl: 5_000,
        altitudeTerrain: 5_000,
        verticalSpeed: -50,
        surfaceSpeed: 540,
        orbitalSpeed: 540,
        atmDensity: 0,
      });
      stream.emit("vessel.surface", {
        biome: "Highlands",
        landedAt: null,
        heightFromTerrain: 5_000,
      });
      stream.emit("vessel.propulsion", {
        totalMass: 1,
        dryMass: 0.5,
        currentThrust: 0,
        availableThrust: 20,
      });
      stream.emit("comms.delay", {
        source: heard === null ? 0 : 1,
        oneWaySeconds: heard,
      });
    });
    await flushResizeObservers();
    await act(async () => {});
    return visibleText();
  }

  const route = (oneWaySeconds: number): LiveRunDelay => ({
    oneWaySeconds,
    route: ["vessel:lander", "ground:KSC"],
    gaps: [],
  });

  it("keeps the link and its round trip while the craft is heard and the prediction has no route", async () => {
    const text = await shown(37, { noRoute: true });
    expect(text).toContain("RT 1min 14s");
    expect(text).not.toMatch(/NO LINK|NEEDS A LINK/);
  });

  it("says no link while the loss is heard, though the prediction has a route again", async () => {
    const text = await shown(null, route(37));
    expect(text).toContain("NO LINK");
    expect(text).not.toMatch(/RT \d/);
  });

  it("takes the round trip from the prediction while both have a route", async () => {
    const text = await shown(37, route(40));
    expect(text).toContain("RT 1min 20s");
  });
});
