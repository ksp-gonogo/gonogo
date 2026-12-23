import {
  clearBodies,
  DashboardItemContext,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { installFixedSizeResizeObserver } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { KeplerPeriodComponent } from "./index";

describe("KeplerPeriodComponent", () => {
  let restoreResizeObserver: () => void = () => {};
  let stream: ReturnType<typeof setupStreamFixture>;

  beforeEach(() => {
    clearBodies();
    registerStockBodies();
    restoreResizeObserver = installFixedSizeResizeObserver({
      width: 400,
      height: 300,
    });
    stream = setupStreamFixture({
      pinnedUt: 10,
      suspendFrames: true,
    });
  });

  afterEach(() => {
    clearBodies();
    restoreResizeObserver();
    vi.unstubAllGlobals();
  });

  function renderKepler() {
    return render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "kepler-test" }}>
          <KeplerPeriodComponent config={{}} id="kepler-test" />
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
  }

  it("draws the Kepler curve once a known body is selected", async () => {
    const { container } = renderKepler();

    act(() => {
      stream.emit("trackingStation.bodies", {
        bodies: [
          {
            name: "Kerbin",
            index: 1,
            parentIndex: 0,
            radius: 600000,
            orbit: null,
          },
        ],
      });
      stream.emit("vessel.orbit", {
        referenceBodyIndex: 1,
        sma: 700000,
        ecc: 0.01,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 10,
        mu: 3.5316e12,
      });
      stream.emit("vessel.identity", { parentBodyIndex: null, launchUt: null });
    });

    await waitFor(() => {
      expect(
        container.querySelectorAll("path[stroke-dasharray]").length,
      ).toBeGreaterThan(0);
    });
  });

  it("falls back to the parent body when the orbit names no reference body", async () => {
    const { container } = renderKepler();

    act(() => {
      stream.emit("trackingStation.bodies", {
        bodies: [
          {
            name: "Mun",
            index: 2,
            parentIndex: 1,
            radius: 200000,
            orbit: null,
          },
        ],
      });
      // An unresolvable reference body index falls back to the parent body.
      stream.emit("vessel.orbit", {
        referenceBodyIndex: 999,
        sma: 700000,
        ecc: 0.01,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 10,
        mu: 3.5316e12,
      });
      stream.emit("vessel.identity", { parentBodyIndex: 2, launchUt: null });
    });

    await waitFor(() => {
      expect(
        container.querySelectorAll("path[stroke-dasharray]").length,
      ).toBeGreaterThan(0);
    });
  });

  // Radius and gravitational parameter come from the streamed roster, so a planet-pack body still draws.
  it("draws the curve for a body the stock table has never heard of", async () => {
    const { container } = renderKepler();

    act(() => {
      stream.emit("trackingStation.bodies", {
        bodies: [
          {
            name: "Earth",
            index: 1,
            parentIndex: 0,
            radius: 6_371_000,
            gravParameter: 3.986004418e14,
            orbit: null,
          },
        ],
      });
      stream.emit("vessel.orbit", {
        referenceBodyIndex: 1,
        sma: 6_771_000,
        ecc: 0.01,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 10,
        mu: 3.986004418e14,
      });
      stream.emit("vessel.identity", { parentBodyIndex: 1, launchUt: null });
    });

    await waitFor(() => {
      expect(
        container.querySelectorAll("path[stroke-dasharray]").length,
      ).toBeGreaterThan(0);
    });
    expect(screen.queryByText(/Unknown body/)).toBeNull();
    expect(screen.queryByText(/No reference data/)).toBeNull();
  });
  it("says why the plot is empty before any orbit has arrived", async () => {
    renderKepler();
    await waitFor(() => {
      expect(screen.getByText(/No orbit reported/)).toBeTruthy();
    });
  });

  it("says an escape trajectory has no period rather than drawing nothing", async () => {
    renderKepler();
    act(() => {
      stream.emit("vessel.orbit", {
        referenceBodyIndex: 1,
        sma: -2_000_000,
        ecc: 1.4,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 10,
        mu: 3.5316e12,
      });
    });
    await waitFor(() => {
      expect(screen.getByText(/escape trajectory/)).toBeTruthy();
    });
  });

  it("draws the landed message alone, with no axes or legend beside it", async () => {
    const { container } = renderKepler();

    act(() => {
      stream.emit("vessel.orbit", {
        referenceBodyIndex: 1,
        sma: 700000,
        ecc: 0.01,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 10,
        mu: 3.5316e12,
      });
      stream.emit("vessel.identity", {
        parentBodyIndex: 1,
        launchUt: null,
        situation: 1,
      });
    });

    await waitFor(() =>
      expect(screen.getByText("Splashed down: no orbit.")).toBeInTheDocument(),
    );
    expect(container.querySelector("svg")).toBeNull();
    expect(screen.queryByText(/Semi-major axis/)).toBeNull();
  });
});
