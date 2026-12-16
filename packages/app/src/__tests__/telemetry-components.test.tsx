/**
 * Smoke tests for telemetry visualisation components:
 * Rendezvous, OrbitView, GroundTrack.
 *
 * These are integration tests: real data source, real hooks, real components,
 * only the network is intercepted by MSW.
 */

import {
  GroundTrackComponent,
  OrbitViewComponent,
  RendezvousComponent,
} from "@ksp-gonogo/components";
import {
  clearBodies,
  clearRegistry,
  DashboardItemContext,
  registerStockBodies,
} from "@ksp-gonogo/core";
import {
  PropagationHorizonKindLike,
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  TrajectoryKindLike,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import { Quality } from "@ksp-gonogo/sitrep-sdk";
import {
  createFakeWallClock,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import {
  installFixedSizeResizeObserver,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function renderWidget(tree: ReactElement, instanceId = "t") {
  return render(
    <DashboardItemContext.Provider value={{ instanceId }}>
      {tree}
    </DashboardItemContext.Provider>,
  );
}

let restoreResizeObserver: () => void = () => {};

beforeEach(() => {
  clearRegistry();
  registerStockBodies();

  // GroundTrack's `useMapResize` constructs a `ResizeObserver` on mount; jsdom
  // has no implementation. Stub the same fixed-size fake the widget's own
  // `GroundTrack/index.test.tsx` uses so the full-map render path can measure.
  restoreResizeObserver = installFixedSizeResizeObserver({
    width: 600,
    height: 300,
  });
});

afterEach(async () => {
  /*
   * A reading reaches the tree on the store's own frame, so `waitFor` can return
   * on the first commit that shows it, before that commit's effects have
   * measured the widget. Two turns of the timer queue let that update land here.
   */
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  clearBodies();
  restoreResizeObserver();
  vi.unstubAllGlobals();
});

// Helper: mount a real TelemetryProvider (TelemetryClient + TimelineStore
// over a StubTransport) for widgets that read via the canonical `useTelemetry`
// stream path post-P1 vocabulary migration. Mirrors
// `packages/components/src/test/setupStreamFixture.tsx` (the pattern used by
// Rendezvous's and OrbitView's own dedicated stream tests), duplicated
// here in miniature rather than imported, since `@ksp-gonogo/components`'s test
// helpers aren't part of its published surface.
function setupTelemetryStream() {
  const wall = createFakeWallClock();
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);

  function Provider({ children }: { children: ReactNode }) {
    return (
      <TelemetryProvider client={client} store={store}>
        {children}
      </TelemetryProvider>
    );
  }

  return {
    // Forwards the transport's optional 3rd meta arg (e.g. quality) so tests can emit an OnRails vessel.orbit: the orbit solve behind the apsis figures declines under physics.
    emit: (...args: Parameters<typeof transport.emit>) =>
      transport.emit(...args),
    Provider,
  };
}

describe("OrbitViewComponent figures", () => {
  it("renders ORBIT VIEW heading", () => {
    renderWidget(<OrbitViewComponent id="t" />);
    expect(screen.getByText("ORBIT VIEW")).toBeInTheDocument();
  });

  it("shows dashes before data arrives", () => {
    renderWidget(<OrbitViewComponent id="t" />);
    const dashes = screen.getAllByText(NULL_DISPLAY);
    expect(dashes.length).toBeGreaterThan(0);
  });

  it("shows apoapsis value when data arrives", async () => {
    // OrbitView solves apoapsis from `vessel.orbit` on rails, measured from the reference body's radius in `trackingStation.bodies`: sma*(1+ecc) - radius. sma 850k, ecc 0, Kerbin radius 600k -> 250_000 -> formatDistance '250.0 km'.
    const stream = setupTelemetryStream();
    renderWidget(
      <stream.Provider>
        <OrbitViewComponent id="t" />
      </stream.Provider>,
    );
    act(() => {
      stream.emit("trackingStation.bodies", {
        bodies: [
          {
            name: "Kerbin",
            index: 1,
            parentIndex: 0,
            radius: 600_000,
            orbit: null,
          },
        ],
      });
      stream.emit(
        "vessel.orbit",
        {
          referenceBodyIndex: 1,
          sma: 850_000,
          ecc: 0,
          inc: 0,
          lan: null,
          argPe: null,
          meanAnomalyAtEpoch: 0,
          epoch: 0,
          mu: 3.5316e12,
          // The apsis figures need a drawable shape: the widget asks the propagation seam what shape the orbit is, and a sample with no stated shape gets none. This is the horizon the stock analytic producer sends.
          horizon: {
            kind: PropagationHorizonKindLike.Unbounded,
            trajectoryKind: TrajectoryKindLike.Analytic,
          },
        },
        { quality: Quality.OnRails },
      );
    });
    await waitFor(() => expect(visibleText()).toContain("250.0 km"));
  });

  it("shows reference body when provided", async () => {
    // The subtitle names `vessel.orbit.referenceBodyIndex` through `trackingStation.bodies`, so those two are what it is fed.
    const stream = setupTelemetryStream();
    renderWidget(
      <stream.Provider>
        <OrbitViewComponent id="t" />
      </stream.Provider>,
    );
    act(() => {
      stream.emit("vessel.orbit", { referenceBodyIndex: 1 });
      stream.emit("trackingStation.bodies", {
        bodies: [{ index: 1, name: "Kerbin" }],
      });
    });
    await waitFor(() => expect(screen.getByText("Kerbin")).toBeInTheDocument());
  });
});

describe("RendezvousComponent", () => {
  it("waits for telemetry rather than claiming no target is set, before anything is received", () => {
    // The old assertion (and this test's own old title) had it backwards: "not
    // yet received" is pending, and "No target set in KSP" is a claim about the
    // GAME that only a tombstone can support. `TopicReading<T>` splits the two, and
    // no provider is mounted here at all, so this is the pending branch.
    renderWidget(<RendezvousComponent config={{}} id="tar" />, "tar");
    expect(
      screen.getByText("Waiting for target telemetry"),
    ).toBeInTheDocument();
    expect(screen.queryByText("No target set in KSP")).toBeNull();
  });

  it("shows target name and distance when telemetry arrives", async () => {
    // P1: the widget no longer reads a legacy `tar.distance`
    // scalar: it derives distance client-side from the `vessel.target` Vec3
    // `relativePosition` (see Rendezvous's own `stream.test.tsx`).
    // `tar.name` maps to `vessel.target.name`, a raw-field subtopic of the
    // same carried record, so it rides the stream too, no legacy "data"
    // WS emission needed for this case.
    const stream = setupTelemetryStream();
    const { container } = renderWidget(
      <stream.Provider>
        <RendezvousComponent config={{}} id="tar" />
      </stream.Provider>,
    );
    act(() => {
      // Magnitude of (12_000_000, 0, 0) = 12_000_000 m.
      stream.emit("vessel.target", {
        name: "Mun",
        kind: 1,
        vesselId: null,
        bodyIndex: 2,
        relativePosition: { x: 12_000_000, y: 0, z: 0 },
        relativeVelocity: { x: 0, y: 0, z: 0 },
      });
    });
    await waitFor(() => expect(screen.getByText("Mun")).toBeInTheDocument());
    // `visibleText`, not `getByText`: `<Unit>` renders the number and the
    // symbol as separate elements with the spoken word alongside, so the
    // readout is no longer one text node.
    await waitFor(() => expect(visibleText(container)).toContain("12.0 Mm"));
  });

  it("shows target name with dash when distance is unavailable", async () => {
    // P1: `tar.name` has no shim left to map through (the
    // widget reads `vessel.target` natively), feed the name via the stream
    // with no `relativePosition`, so `tarDistance` stays undefined and the
    // distance readout falls back to the dash.
    const stream = setupTelemetryStream();
    renderWidget(
      <stream.Provider>
        <RendezvousComponent config={{}} id="tar" />
      </stream.Provider>,
    );
    act(() => {
      stream.emit("vessel.target", {
        name: "Duna",
        kind: 1,
        vesselId: null,
        bodyIndex: 2,
      });
    });
    await waitFor(() => expect(screen.getByText("Duna")).toBeInTheDocument());
    // The range, the closing rate and the offsets each print their own dash.
    expect(screen.getAllByText(NULL_DISPLAY).length).toBeGreaterThan(0);
  });
});

describe("OrbitViewComponent", () => {
  it("renders ORBIT VIEW heading", () => {
    renderWidget(<OrbitViewComponent id="t" />);
    expect(screen.getByText("ORBIT VIEW")).toBeInTheDocument();
  });

  it('shows "No orbital data" before any values arrive', () => {
    renderWidget(<OrbitViewComponent id="t" />);
    expect(screen.getByText("No orbital data")).toBeInTheDocument();
  });

  it("renders SVG diagram when orbital data arrives", async () => {
    // P1: OrbitView reads exclusively off the canonical
    // `useTelemetry("vessel.orbit")` stream overload now: no legacy
    // DataSource fallback (see OrbitView's own `stream.test.tsx`).
    //
    // The `horizon` is not optional decoration: the widget asks the
    // propagation seam what shape this trajectory is before drawing one, and a
    // sample with no stated shape gets no conic. This is what the stock
    // analytic producer sends (`AnalyticHorizon()` in `VesselViewProvider.cs`).
    const stream = setupTelemetryStream();
    renderWidget(
      <stream.Provider>
        <OrbitViewComponent id="t" />
      </stream.Provider>,
    );
    act(() => {
      // Whole elements, as the wire always carries them: a conic with no gravitational parameter or epoch cannot be advanced, and the widget then draws nothing.
      stream.emit("vessel.orbit", {
        sma: 700_000,
        ecc: 0.1,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 0,
        epoch: 0,
        mu: 3.5316e12,
        horizon: {
          kind: PropagationHorizonKindLike.Unbounded,
          trajectoryKind: TrajectoryKindLike.Analytic,
        },
      });
      // The roster the conic declares alongside the horizon. The apsis radii
      // the diagram is drawn from are solved through that conic, so without it
      // there is nothing to draw.
      stream.emit("trackingStation.bodies", { bodies: [] });
    });
    await waitFor(() =>
      expect(
        screen.getByRole("img", { name: /orbital diagram/i }),
      ).toBeInTheDocument(),
    );
  });
});

describe("GroundTrackComponent", () => {
  // GroundTrack reads position off `vessel.flight.latitude`/`.longitude`, and names the header body from `vessel.identity.parentBodyIndex` through `trackingStation.bodies`.
  function emitKerbin(stream: ReturnType<typeof setupTelemetryStream>) {
    stream.emit("vessel.identity", { parentBodyIndex: 1, launchUt: null });
    stream.emit("trackingStation.bodies", {
      bodies: [{ index: 1, name: "Kerbin" }],
    });
  }

  it("renders GROUND TRACK heading", () => {
    renderWidget(<GroundTrackComponent id="t" />);
    expect(screen.getByText("GROUND TRACK")).toBeInTheDocument();
  });

  it('shows "Waiting for telemetry" before a body arrives', () => {
    renderWidget(<GroundTrackComponent id="t" />);
    expect(screen.getByText("Waiting for telemetry...")).toBeInTheDocument();
  });

  it("shows body name in header once the parent body arrives", async () => {
    const stream = setupTelemetryStream();
    renderWidget(
      <stream.Provider>
        <GroundTrackComponent id="t" />
      </stream.Provider>,
    );
    act(() => emitKerbin(stream));
    await waitFor(() => expect(screen.getByText("Kerbin")).toBeInTheDocument());
  });

  it('shows "No position data" when body is known but lat/lon not yet received', async () => {
    const stream = setupTelemetryStream();
    renderWidget(
      <stream.Provider>
        <GroundTrackComponent id="t" />
      </stream.Provider>,
    );
    act(() => emitKerbin(stream));
    await waitFor(() => expect(screen.getByText("Kerbin")).toBeInTheDocument());
    expect(screen.getByText("No position data")).toBeInTheDocument();
  });

  it('hides "No position data" overlay once position arrives', async () => {
    const stream = setupTelemetryStream();
    renderWidget(
      <stream.Provider>
        <GroundTrackComponent id="t" />
      </stream.Provider>,
    );
    act(() => {
      emitKerbin(stream);
      stream.emit("vessel.flight", { latitude: -0.1, longitude: 285.4 });
    });
    await screen.findByText("Kerbin");
    expect(screen.queryByText("No position data")).not.toBeInTheDocument();
  });
});
