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

/*
 * A lander on its way down to the Mun under a throttle held low, 36 s of
 * signal delay from the command centre. Its last reading has it 1.2 km over
 * the ground and falling at 60 m/s, and the prediction flown from that reading
 * has it on the ground 20 s later, still at 60 m/s.
 */
const READ_AT = 80_000;
const DELAY = 36;
const DOWN_AT = READ_AT + 20;
const FALL = 60;
const GROUND = 2_600;
const MUN = { index: 2, radius: 200_000, mu: 65_138_397_520.78069 };

const heightAt = (ut: number) =>
  GROUND + FALL * (DOWN_AT - Math.min(ut, DOWN_AT));

const RUN: LiveRun = {
  startUt: READ_AT,
  endUt: READ_AT + 600,
  endReason: "the craft is on the ground",
  gaps: [],
  events: [],
  outcome: {
    kind: "impact",
    ut: DOWN_AT,
    latitude: 0,
    longitude: 0,
    speed: FALL,
    bodyIndex: MUN.index,
  },
  stateAt: (ut) => {
    const r = MUN.radius + heightAt(ut);
    const sma = -MUN.mu / (FALL ** 2 - (2 * MUN.mu) / r);
    return {
      altitudeAsl: heightAt(ut),
      orbitalSpeed: FALL,
      referenceBodyIndex: MUN.index,
      sma,
      ecc: 0.999999,
      inc: 0,
      lan: 0,
      argPe: 0,
      meanAnomalyAtEpoch: Math.PI + 0.01,
      mu: MUN.mu,
    };
  },
  figuresAt: (ut) => ({
    latitude: 0,
    longitude: 0,
    verticalSpeed: -FALL,
    surfaceSpeed: FALL,
    altitudeTerrain: heightAt(ut) - GROUND,
  }),
  spreadAt: () => undefined,
};

describe("LandingStatus once a predicted landing has passed with no newer reading", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
    stream = setupStreamFixture({ pinnedUt: READ_AT, suspendFrames: true });
    clearReckoners();
    registerCoreReckoners();
    setLiveRun(RUN);
  });

  afterEach(() => {
    restoreResizeObserver();
    setLiveRun(undefined);
    clearReckoners();
    registerLegacyReckoners();
  });

  /** The page `after` seconds past the reading, which is the newest the centre has. */
  async function pageAt(after: number): Promise<string> {
    const { container } = render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "passed" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="passed" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    const meta = { validAt: READ_AT, quality: Quality.Loaded };
    await act(async () => {
      stream.emit(
        "trackingStation.bodies",
        {
          bodies: [
            {
              name: "Mun",
              index: MUN.index,
              parentIndex: 1,
              radius: MUN.radius,
              gravParameter: MUN.mu,
              hasAtmosphere: false,
              orbit: null,
            },
          ],
        },
        meta,
      );
      stream.emit(
        "vessel.identity",
        {
          vesselId: "lander",
          name: "Lander",
          vesselType: 0,
          situation: Situation.SubOrbital,
          parentBodyIndex: MUN.index,
          launchUt: null,
        },
        meta,
      );
      const state = RUN.stateAt(READ_AT);
      stream.emit("vessel.orbit", { ...state, epoch: READ_AT }, meta);
      stream.emit(
        "vessel.flight",
        {
          latitude: 0,
          longitude: 0,
          altitudeAsl: heightAt(READ_AT),
          altitudeTerrain: heightAt(READ_AT) - GROUND,
          verticalSpeed: -FALL,
          surfaceSpeed: FALL,
          orbitalSpeed: FALL,
        },
        meta,
      );
      stream.emit(
        "vessel.surface",
        {
          biome: "Lowlands",
          landedAt: null,
          heightFromTerrain: heightAt(READ_AT) - GROUND,
        },
        meta,
      );
      stream.emit(
        "vessel.propulsion",
        {
          availableThrust: 60,
          currentThrust: 5,
          totalMass: 4,
          dryMass: 2,
        },
        meta,
      );
      stream.emit("comms.delay", { source: 0, oneWaySeconds: DELAY }, meta);
    });
    await act(async () => {
      stream.store.setTransportConnected(false);
      stream.scrubTo(READ_AT + after);
    });
    await flushResizeObservers();
    /* The store draws once more on the browser's next frame. */
    await act(async () => {
      await new Promise((done) => requestAnimationFrame(done));
    });
    return visibleText(container);
  }

  it("gives the abort while the prediction still has the craft falling too fast to stop", async () => {
    const text = await pageAt(DOWN_AT - READ_AT - 1);
    expect(text).toMatch(/NO LANDING VECTOR/);
  });

  it("gives no abort for a landing the prediction has behind it", async () => {
    const text = await pageAt(DELAY);
    expect(text).toMatch(/Impact expected\d+s ago/);
    expect(text).not.toMatch(/NO LANDING VECTOR|ABORT|no path/);
  });
});
