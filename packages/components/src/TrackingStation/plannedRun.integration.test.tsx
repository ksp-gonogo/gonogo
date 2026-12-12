import {
  type TelemetryOverlay,
  TelemetryOverlayProvider,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { TrackingStationComponent } from "./index";

/**
 * In Planning, System View draws the Planning run's path the way Ground Track does, apart from the game's own patches, and marks where the run crosses a sphere of influence.
 */

const KERBOL_MU = 1.1723328e18;
const KERBIN_MU = 3.5316e12;
const MUN_MU = 6.5138398e10;

const BODIES = {
  bodies: [
    {
      index: 0,
      name: "Kerbol",
      parentIndex: null,
      radius: 261_600_000,
      gravParameter: KERBOL_MU,
      orbit: null,
    },
    {
      index: 1,
      name: "Kerbin",
      parentIndex: 0,
      radius: 600_000,
      gravParameter: KERBIN_MU,
      sphereOfInfluence: 84_159_286,
      orbit: {
        sma: 13_599_840_256,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 0,
      },
    },
    {
      index: 2,
      name: "Mun",
      parentIndex: 1,
      radius: 200_000,
      gravParameter: MUN_MU,
      sphereOfInfluence: 2_429_559,
      orbit: {
        sma: 12_000_000,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 0,
      },
    },
  ],
};

/** One moment of the run: a circular conic about `bodyIndex`, at the run's own epoch. */
function orbitAt(ut: number, bodyIndex: number) {
  return {
    referenceBodyIndex: bodyIndex,
    sma: bodyIndex === 1 ? 5_000_000 : 400_000,
    ecc: 0,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: ut * 0.01,
    epoch: ut,
    mu: bodyIndex === 1 ? KERBIN_MU : MUN_MU,
    patches: [],
    horizon: { kind: 1, trajectoryKind: 1 },
  };
}

function mount(mode: "planning" | undefined, moments = 40) {
  const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
  const overlay: TelemetryOverlay | undefined =
    mode === undefined
      ? undefined
      : {
          mode,
          topics: ["vessel"],
          client: fixture.client,
          store: fixture.store,
        };
  const view = render(
    <fixture.Provider>
      <TelemetryOverlayProvider overlay={overlay}>
        <TrackingStationComponent
          config={{ frame: "Kerbin" } as never}
          id="sv-planned"
          w={10}
          h={12}
        />
      </TelemetryOverlayProvider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("trackingStation.bodies", BODIES);
    fixture.emit("vessel.identity", {
      vesselId: "v-active",
      name: "Active Craft",
      vesselType: 0,
      situation: 3,
      parentBodyIndex: 1,
    });
    for (let ut = 1; ut <= moments; ut++) {
      fixture.emit("vessel.orbit", orbitAt(ut, ut <= moments / 2 ? 1 : 2), {
        validAt: ut,
        deliveredAt: ut * 1000,
      });
    }
    fixture.scrubTo(moments);
  });
  return { ...view, fixture };
}

describe("System View over a Planning run", () => {
  it("draws the run's path, marks where it enters the Mun's sphere of influence, and keys the path in the legend", async () => {
    const view = mount("planning");
    await waitFor(() => {
      expect(
        view.container.querySelector("path[data-planned-run]"),
      ).not.toBeNull();
    });
    expect(view.container.textContent).toContain("→ Mun");
    expect(view.container.textContent).toContain("Predicted path");
    await act(async () => {});
  });

  it("draws a long run once it is worked out in slices", async () => {
    const view = mount("planning", 600);
    await waitFor(() => {
      expect(
        view.container.querySelector("path[data-planned-run]"),
      ).not.toBeNull();
    });
    expect(view.container.textContent).toContain("→ Mun");
    await act(async () => {});
  });

  it("places the Mun where it is at the time the view is scrubbed to", async () => {
    const view = mount("planning");
    const munAt = () => {
      const dot = view.container
        .querySelector('[aria-label*="Mun"][role="button"]')
        ?.querySelector("circle");
      return [dot?.getAttribute("cx"), dot?.getAttribute("cy")];
    };
    await waitFor(() => expect(munAt()[0]).toBeTruthy());
    const before = munAt();
    /* The view's clock bucket moves on once a second of real time has passed. */
    await act(async () => {
      await new Promise((r) => setTimeout(r, 1_100));
    });
    act(() => view.fixture.scrubTo(255_000));
    await waitFor(() => expect(munAt()).not.toEqual(before));
    await act(async () => {});
  });

  it("draws no run path outside Planning", async () => {
    const view = mount(undefined);
    await act(async () => {});
    expect(view.container.querySelector("path[data-planned-run]")).toBeNull();
    expect(view.container.textContent).not.toContain("Predicted path");
  });
});
