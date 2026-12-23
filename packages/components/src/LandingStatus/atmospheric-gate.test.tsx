import {
  DashboardItemContext,
  PerfBudget,
  registerStockBodies,
} from "@ksp-gonogo/core";
import { Quality, Situation } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { settlePathRequest } from "../test/settlePathRequest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import {
  flushResizeObservers,
  installSizedResizeObserver,
  WidgetContributions,
} from "../test/widgetDomSnapshot";
import { LandingStatusComponent } from "./index";

settlePathRequest();

/** An atmospheric descent's site readouts appear exactly when its terrain plots do, and its held figures are marked. */

const GROUND_SAMPLES = 48;

describe("LandingStatus atmospheric site gate", () => {
  let stream: ReturnType<typeof setupStreamFixture>;
  let restoreResizeObserver: () => void;

  beforeEach(() => {
    for (const b of PerfBudget.getAll()) b.reset();
    registerStockBodies();
    stream = setupStreamFixture({
      pinnedUt: 10,
      suspendFrames: true,
    });
    restoreResizeObserver = installSizedResizeObserver({ w: 720, h: 640 });
  });

  afterEach(() => {
    restoreResizeObserver();
  });

  function renderWidget() {
    return render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "land-gate" }}>
          <WidgetContributions Widget={LandingStatusComponent}>
            <LandingStatusComponent config={{}} id="land-gate" w={8} h={12} />
          </WidgetContributions>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
  }

  /** A Kerbin descent at `agl` metres over a predicted site `drift` degrees of longitude east of the first. */
  function emitDescent(
    agl: number,
    drift = 0,
    terminalVelocity: number | null = 120,
    landing: Record<string, unknown> = {},
  ) {
    stream.emit("trackingStation.bodies", {
      bodies: [
        {
          name: "Kerbin",
          index: 1,
          parentIndex: 0,
          radius: 600_000,
          atmosphere: { depth: 70_000 },
          orbit: null,
        },
      ],
    });
    stream.emit("vessel.identity", {
      vesselId: "gate",
      name: "Gate Capsule",
      vesselType: 0,
      situation: 6,
      parentBodyIndex: 1,
      launchUt: null,
    });
    stream.emit(
      "vessel.orbit",
      {
        referenceBodyIndex: 1,
        sma: 690_000,
        ecc: 0.14,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 10,
        mu: 3_531_600_000_000,
      },
      { quality: Quality.Loaded },
    );
    stream.emit("vessel.flight", {
      latitude: -0.05,
      longitude: -74.6,
      altitudeAsl: agl,
      altitudeTerrain: agl,
      verticalSpeed: -120,
      surfaceSpeed: 150,
      orbitalSpeed: 150,
      atmDensity: 0.5,
    });
    stream.emit("vessel.surface", {
      biome: "Shores",
      landedAt: null,
      heightFromTerrain: agl,
    });
    stream.emit("vessel.propulsion", {
      totalMass: 5,
      dryMass: 3,
      currentThrust: 0,
      availableThrust: 18,
    });
    stream.emit("comms.delay", { source: 0, oneWaySeconds: 0 });
    stream.emit("vessel.landing", {
      outcome: "atmosphere-modelled",
      sampleSource: "predicted",
      predictedLatitude: -0.06,
      predictedLongitude: -74.55 + drift,
      predictedSlopeAngle: 3.2,
      predictedBiome: "Shores",
      groundTrackDistances: Array.from(
        { length: GROUND_SAMPLES },
        (_, i) => i * 10,
      ),
      groundTrackElevations: Array.from({ length: GROUND_SAMPLES }, () => 70),
      terminalVelocity,
      projectedTouchdownSpeed: 7.5,
      atmosphericTimeToImpact: 90,
      descentRegime: "at-terminal",
      parachuteState: "stowed",
      ...landing,
    });
  }

  /** Two frames whose predicted site moves about 10 m, so the prediction reads as settled. */
  async function settleAt(agl: number) {
    renderWidget();
    await flushResizeObservers();
    act(() => emitDescent(agl));
    await waitFor(() =>
      expect(visibleText()).toContain("Atmospheric descent (estimate)"),
    );
    act(() => emitDescent(agl, 0.001));
    await flushResizeObservers();
  }

  it("describes the site once the vessel is low enough for its plots", async () => {
    await settleAt(4_000);
    await waitFor(() =>
      expect(screen.getByText("Touchdown site")).toBeInTheDocument(),
    );
    expect(visibleText()).toContain("slope");
  });

  /** The held-marked figure whose visible text contains `text`, or null. */
  function heldFigure(text: string): Element | null {
    return (
      [...document.querySelectorAll("[data-held]")].find((el) =>
        el.textContent?.includes(text),
      ) ?? null
    );
  }

  function dropLink() {
    act(() => {
      stream.store.setTransportConnected(false);
      stream.store.beginFrame();
    });
  }

  it("marks the held slope and time to impact once the link drops", async () => {
    await settleAt(4_000);
    await waitFor(() => expect(visibleText()).toContain("slope"));
    expect(heldFigure("3.2")).toBeNull();

    dropLink();

    await waitFor(() => {
      expect(heldFigure("3.2")).not.toBeNull();
      expect(heldFigure("1min 30s")).not.toBeNull();
    });
  });

  it("marks the held touchdown speed once the link drops", async () => {
    await settleAt(4_000);
    await waitFor(() => expect(visibleText()).toContain("Touchdown"));
    expect(heldFigure("7.5")).toBeNull();

    dropLink();

    await waitFor(() => expect(heldFigure("7.5")).not.toBeNull());
  });

  it("marks the held air density once the link drops", async () => {
    renderWidget();
    await flushResizeObservers();
    act(() => emitDescent(15_000, 0, null));
    await waitFor(() => expect(visibleText()).toContain("Air density"));
    expect(heldFigure("500.000")).toBeNull();

    dropLink();

    await waitFor(() => expect(heldFigure("500.000")).not.toBeNull());
  });

  it("describes no site above the plots' gate, however settled the prediction", async () => {
    await settleAt(15_000);
    // The slot is kept, as an empty frame under its heading, rather than a plot drawn.
    expect(screen.getByText("Touchdown site")).toBeInTheDocument();
    expect(visibleText()).not.toContain("slope");
    // Its rows are kept too, empty, so a site arriving moves nothing under them.
    expect(screen.getByText("NO SITE")).toBeInTheDocument();
  });

  it("gives the touchdown and the time to it under the canopy a semi-deployed parachute has still to open", async () => {
    const semiDeployed = {
      projectedTouchdownSpeed: 75,
      atmosphericTimeToImpact: 20,
      parachuteState: "deployed",
      parachuteDeployment: "semi-deployed",
      parachuteFullDeployAltitude: 1000,
    };
    renderWidget();
    await flushResizeObservers();
    act(() => emitDescent(4_000, 0, 120, semiDeployed));
    await waitFor(() => expect(visibleText()).toContain("75.0"));
    expect(screen.getByText("est · current config")).toBeInTheDocument();

    act(() =>
      emitDescent(4_000, 0, 120, {
        ...semiDeployed,
        fullDeployTouchdownSpeed: 8.4,
        fullDeployTimeToImpact: 95,
      }),
    );

    await waitFor(() => expect(visibleText()).toContain("8.4"));
    expect(visibleText()).toContain("1min 35s");
    expect(visibleText()).not.toContain("75");
    expect(visibleText()).not.toContain("current config");
    expect(screen.queryByText("est")).toBeNull();
  });

  it("gives a craft coming down on its engine its own speed and time, and does not call it a divert", async () => {
    const powered = {
      terminalVelocity: 255,
      projectedTouchdownSpeed: 253,
      atmosphericTimeToImpact: 0.4,
      descentRegime: "accelerating",
      parachuteState: "none",
      touchdownLimit: 12,
    };
    renderWidget();
    await flushResizeObservers();
    act(() => emitDescent(100, 0, 120, powered));
    await waitFor(() => expect(visibleText()).toContain("253"));
    expect(screen.getByText("DIVERT")).toBeInTheDocument();

    act(() =>
      emitDescent(100, 0, 120, {
        ...powered,
        upwardThrustToWeight: 0.9985,
        poweredTouchdownSpeed: 10,
        poweredTimeToImpact: 9.5,
      }),
    );

    await waitFor(() => expect(visibleText()).toContain("10.0"));
    expect(visibleText()).not.toContain("253");
    expect(visibleText()).not.toContain("accelerating");
    expect(screen.queryByText("DIVERT")).toBeNull();
  });

  it("names no touchdown while the engine would stop the craft above the ground", async () => {
    renderWidget();
    await flushResizeObservers();
    act(() =>
      emitDescent(100, 0, 120, {
        projectedTouchdownSpeed: 253,
        atmosphericTimeToImpact: 0.4,
        upwardThrustToWeight: 1.5,
        poweredTouchdownSpeed: null,
        poweredTimeToImpact: null,
      }),
    );
    await waitFor(() => expect(visibleText()).toContain("Impact in"));
    expect(visibleText()).not.toContain("253");
    expect(screen.queryByText("DIVERT")).toBeNull();
  });

  /** A plane on its wheels at 73 m/s, whose wheels' own crash tolerance is 50 m/s. */
  const plane = (sink: number) => ({
    projectedTouchdownSpeed: 73,
    atmosphericTimeToImpact: 20,
    touchdownLimit: 50,
    touchdownSinkSpeed: sink,
    touchdownSinkLimit: 12,
  });

  it("does not call a plane landing on its wheels at 73 m/s and a gentle sink a divert", async () => {
    renderWidget();
    await flushResizeObservers();
    act(() => emitDescent(40, 0, 80, plane(2)));

    await waitFor(() => expect(visibleText()).toContain("73.0"));
    expect(screen.queryByText("DIVERT")).toBeNull();
  });

  it("calls the same plane flown into the ground at 20 degrees a divert", async () => {
    renderWidget();
    await flushResizeObservers();
    act(() => emitDescent(40, 0, 80, plane(25)));

    await waitFor(() => expect(visibleText()).toContain("73.0"));
    expect(screen.getByText("DIVERT")).toBeInTheDocument();
  });

  it("judges a plane with its wheels up by its whole speed", async () => {
    renderWidget();
    await flushResizeObservers();
    act(() =>
      emitDescent(40, 0, 80, {
        ...plane(2),
        touchdownLimit: 20,
        touchdownSinkLimit: null,
      }),
    );

    await waitFor(() => expect(visibleText()).toContain("73.0"));
    expect(screen.getByText("DIVERT")).toBeInTheDocument();
  });

  it("keeps to the sink it came down at once the plane is rolling", async () => {
    const flight = {
      latitude: -0.05,
      longitude: -74.6,
      altitudeAsl: 2,
      altitudeTerrain: 2,
      verticalSpeed: -2,
      surfaceSpeed: 73,
      atmDensity: 1.2,
    };
    renderWidget();
    await flushResizeObservers();
    act(() => {
      emitDescent(2, 0, 80, plane(2));
      stream.emit("vessel.flight", flight);
    });
    await waitFor(() =>
      expect(screen.getAllByText("SAFE")).not.toHaveLength(0),
    );

    act(() => {
      stream.emit("vessel.identity", {
        vesselId: "gate",
        name: "Gate Capsule",
        vesselType: 0,
        situation: Situation.Landed,
        parentBodyIndex: 1,
        launchUt: null,
      });
      stream.emit("vessel.flight", { ...flight, verticalSpeed: 0 });
    });

    expect(await screen.findByText("LANDED")).toBeInTheDocument();
    expect(screen.queryByText("DIVERT")).toBeNull();
  });
});
