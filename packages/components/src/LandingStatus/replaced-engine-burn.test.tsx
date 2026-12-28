import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import recording from "./__fixtures__/rig/replaced-engine-burn.json";
import { LandingStatusComponent } from "./index";

/*
 * A Mun landing burn recorded on an engine module with its own thrust code: `burning[].stages` is what the game's
 * stage simulation answered, `burning[].published` what the mod makes of it.
 */

const MU = 6.5138398e10;
const RADIUS = 200_000;
const SMA = RADIUS + 6_000;
const ECC = 9_000 / SMA;

describe("LandingStatus through a burn the game draws no fuel for", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
  });

  afterEach(() => {
    restoreResizeObserver();
  });

  type Stage = (typeof recording.burning)[number]["stages"][number];

  function emit(stages: Stage[]) {
    const asl = 12_000;
    const r = RADIUS + asl;
    const speed = Math.sqrt(MU * (2 / r - 1 / SMA));
    const across = Math.sqrt(MU * SMA * (1 - ECC * ECC)) / r;
    const down = Math.sqrt(speed * speed - across * across);
    const eccentric = -Math.acos((1 - r / SMA) / ECC);
    const total = stages.reduce((sum, s) => sum + s.dvActual, 0);
    stream.emit("trackingStation.bodies", {
      bodies: [
        {
          name: "Mun",
          index: 3,
          parentIndex: 0,
          radius: RADIUS,
          rotationPeriod: 138_984.376574476,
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
      parentBodyIndex: 3,
      launchUt: null,
    });
    stream.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 3,
        sma: SMA,
        ecc: ECC,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: eccentric - ECC * Math.sin(eccentric),
        epoch: 10,
        mu: MU,
      },
      { quality: Quality.Loaded },
    );
    stream.emit("vessel.flight", {
      latitude: 0,
      longitude: 0,
      altitudeAsl: asl,
      altitudeTerrain: 10_600,
      verticalSpeed: -down,
      surfaceSpeed: Math.hypot(down, across),
      orbitalSpeed: speed,
      atmDensity: 0,
    });
    stream.emit("vessel.surface", {
      biome: "Midlands",
      landedAt: null,
      heightFromTerrain: 10_600,
    });
    stream.emit("vessel.propulsion", {
      availableThrust: 220,
      availableThrustKnown: true,
      currentThrust: 220,
      totalMass: stages[0].startMass,
      dryMass: stages[0].dryMass,
      thrustBuildUp: null,
    });
    stream.emit("vessel.structure", { currentStage: 2 });
    stream.emit("dv.stages", stages);
    stream.emit("dv.summary", {
      stageCount: stages.length,
      totalDvActual: total,
      totalDvVac: total,
    });
    stream.emit("comms.delay", { source: 0, oneWaySeconds: 0 });
  }

  async function screenWith(stages: Stage[]) {
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-burn" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-burn" w={14} h={24} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    await flushResizeObservers();
    act(() => emit(stages));
    await flushResizeObservers();
    await waitFor(() => expect(visibleText()).toMatch(/available dv/i));
    await act(async () => {});
    return visibleText();
  }

  const asPublished = (sample: (typeof recording.burning)[number]) =>
    sample.stages.map((s) =>
      s.stage === sample.published.stage
        ? {
            ...s,
            dvVac: sample.published.dvVac,
            dvAsl: sample.published.dvVac,
            dvActual: sample.published.dvVac,
            endMass: sample.published.endMass,
          }
        : s,
    );

  it("can be fooled by the game's own zero", async () => {
    const text = await screenWith(recording.burning[3].stages);
    expect(text).toMatch(/insufficient dV/i);
  });

  it.each([
    0,
    3,
    recording.burning.length - 1,
  ])("has the Δv to land at sample %i of the burn", async (index) => {
    const text = await screenWith(asPublished(recording.burning[index]));
    expect(text).not.toMatch(/insufficient dV/i);
    expect(text).not.toMatch(/divert|abort/i);
    expect(text).toMatch(/affordableyes/i);
  });
});
