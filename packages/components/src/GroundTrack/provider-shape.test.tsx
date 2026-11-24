import {
  clearBodies,
  DashboardItemContext,
  registerStockBodies,
} from "@ksp-gonogo/core";
import type { PropagationHorizonLike } from "@ksp-gonogo/sitrep-client";
import { Quality } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import {
  ANALYTIC_UNBOUNDED_HORIZON,
  integratedHorizon,
  UNBOUNDED_HORIZON,
} from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { GroundTrackComponent } from "./index";

/**
 * The predicted ground track is the propagation provider's own path: asked of
 * it when the horizon riding the reading says the trajectory is a conic, and
 * the drawn orbit curve's answer when the provider integrates. A reading that
 * states reach but not shape gets no track. The maneuver overlay is not gated
 * here: `vessel.maneuver` names its own planner.
 */

const KERBIN_MU = 3.5316e12;
const PINNED_UT = 100;

// Unmount before clearing the body registry, which would notify a mounted tree outside `act`.
const trees: Array<() => void> = [];
afterEach(() => {
  for (const unmount of trees.splice(0)) unmount();
  clearBodies();
});

async function mountMap(horizon: PropagationHorizonLike) {
  registerStockBodies();
  const fixture = setupStreamFixture({
    pinnedUt: PINNED_UT,
    suspendFrames: true,
  });
  const { container, unmount } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "map-shape" }}>
        <GroundTrackComponent id="map-shape" w={14} h={14} config={{}} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  trees.push(unmount);
  act(() => {
    fixture.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 1,
        sma: 700_000,
        ecc: 0.01,
        inc: 20,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: PINNED_UT,
        mu: KERBIN_MU,
        horizon,
        patches: [
          {
            sma: 700_000,
            ecc: 0.01,
            inc: 20,
            lan: 0,
            argPe: 0,
            meanAnomalyAtEpoch: 0,
            epoch: PINNED_UT,
            period: 2_000,
            startUt: PINNED_UT,
            endUt: PINNED_UT + 2_000,
            patchStartTransition: 4,
            patchEndTransition: 1,
            peA: 93_000,
            apA: 107_000,
            semiLatusRectum: 699_930,
            semiMinorAxis: 699_965,
            referenceBody: "Kerbin",
            referenceBodyIndex: 1,
            mu: KERBIN_MU,
          },
        ],
      },
      { quality: Quality.OnRails },
    );
    fixture.emit("vessel.flight", {
      latitude: 12,
      longitude: -30,
      altitudeAsl: 100_000,
      altitudeTerrain: 100_000,
      verticalSpeed: 0,
      surfaceSpeed: 2200,
      orbitalSpeed: 2200,
      gForce: 0,
      dynamicPressureKPa: 0,
      mach: 0,
      atmDensity: 0,
    });
    fixture.emit("vessel.identity", {
      vesselId: "v1",
      name: "Test Vessel",
      vesselType: 0,
      // In orbit, as the elements beside it say: a craft on the ground lays no track.
      situation: 3,
      parentBodyIndex: 1,
      launchUt: 0,
    });
    fixture.emit("trackingStation.bodies", {
      bodies: [
        {
          index: 1,
          name: "Kerbin",
          parentIndex: 0,
          radius: 600_000,
          gravParameter: KERBIN_MU,
          rotationPeriod: 21_549.425,
          initialRotation: 90,
        },
      ],
    });
  });
  await flushFrames();
  // The track is the provider's answer, asked once the reads above settle, so it lands a frame later.
  await flushFrames();
  return container;
}

/** How many polyline segments the predicted-track layer was handed. */
function segments(container: HTMLElement): number {
  const el = container.querySelector("[data-prediction-segments]");
  return Number(el?.getAttribute("data-prediction-segments") ?? "-1");
}

/** Flush the provider's frames so the stream-driven re-render commits inside `act`; a `waitFor` alone lets it land outside. */
async function flushFrames(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
  });
}

describe("GroundTrack predicts the ground track only in the shape the provider states", () => {
  it("draws the track when the provider says its trajectories are analytic", async () => {
    const container = await mountMap(ANALYTIC_UNBOUNDED_HORIZON);
    expect(segments(container)).toBeGreaterThan(0);
  });

  it("draws no track, and says why, when the producer states reach but not shape", async () => {
    const container = await mountMap(UNBOUNDED_HORIZON);
    expect(segments(container)).toBe(0);
    // The imaging chip prints a bare "NO DATA" too, so the words only the refusal caption carries are what is asserted.
    expect(visibleText(container)).toContain(
      "CANNOT MODEL: no predicted ground track",
    );
  });

  it("draws the provider's own path when the provider integrates", async () => {
    const container = await mountMap(integratedHorizon(PINNED_UT + 2_000));
    expect(segments(container)).toBeGreaterThan(0);
  });

  it("keeps the vessel marker and the position readouts when the track is refused", async () => {
    // The position is measured, not extrapolated, so only the forward track goes.
    const container = await mountMap(UNBOUNDED_HORIZON);
    // The map is drawn: only one layer is empty.
    expect(container.querySelectorAll("canvas").length).toBe(5);
    expect(visibleText(container)).not.toContain("No position data");
    expect(visibleText(container)).not.toContain("Waiting for telemetry");
  });
});
