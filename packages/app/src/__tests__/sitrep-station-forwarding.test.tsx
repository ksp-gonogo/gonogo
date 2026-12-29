/**
 * Two-screen integration proof for station-side Sitrep-stream forwarding:
 * sequential render, direct in-process wiring, fake peerjs.
 *
 * What's real here: `PeerHostService`, `PeerClientService`, `SitrepPeerRelay`,
 * `PeerTransport`, `TelemetryClient`, `TelemetryProvider`: every class this
 * milestone touches, unmocked. What's faked: PeerJS itself (an in-process
 * bidirectional mock: no real WebRTC/browser networking is available in
 * jsdom) and the host's connection to the mod (a `StubTransport` standing in
 * for a live `WebSocketTransport`, driven with hand-authored frames instead
 * of a recorded fixture: the gitignored `reference-wire-fixture.json` isn't
 * available in CI, so this keeps the test self-contained and deterministic).
 *
 * This does not render the full `MainScreen`/`StationScreen` screen
 * components: those are covered by `tsc --noEmit` on the real wiring edits
 * in those files. This test proves the forwarding plumbing those screens
 * mount: a host-side `TelemetryClient` -> `SitrepPeerRelay` ->
 * `PeerHostService` -> (fake PeerJS) -> `PeerClientService` -> `PeerTransport`
 * -> a station-side `TelemetryClient`/`TimelineStore`.
 */

// ---------------------------------------------------------------------------
// Fake PeerJS: bidirectional in-process mock (adapted from the retired
// recorded-fixture harness at `cb96f069^`). Two `FakePeer`s in the same
// process find each other by id through `peerRegistry`; `peer.connect(id)`
// pairs `FakeDataConnection`s so `send()` on one side lands in the other's
// `"data"` listener: close enough to real PeerJS to exercise the real
// `PeerHostService`/`PeerClientService` classes without any WebRTC.
// ---------------------------------------------------------------------------
const peerLatency = vi.hoisted(() => ({ ms: 0 }));

const peerRegistry = vi.hoisted(
  () =>
    new Map<
      string,
      { emit: (event: string, ...args: unknown[]) => void; destroyed: boolean }
    >(),
);

vi.mock("peerjs", () => {
  type Listener = (...args: unknown[]) => void;

  class FakeDataConnection {
    peer: string;
    open = false;
    private listeners = new Map<string, Listener[]>();
    private remote: FakeDataConnection | null = null;

    constructor(remotePeerId: string) {
      this.peer = remotePeerId;
    }

    on(event: string, cb: Listener): this {
      const bucket = this.listeners.get(event) ?? [];
      bucket.push(cb);
      this.listeners.set(event, bucket);
      return this;
    }

    emit(event: string, ...args: unknown[]) {
      this.listeners
        .get(event)
        ?.slice()
        .forEach((cb) => {
          cb(...args);
        });
    }

    pair(remote: FakeDataConnection) {
      this.remote = remote;
      remote.remote = this;
    }

    markOpen() {
      this.open = true;
      queueMicrotask(() => this.emit("open"));
    }

    send(data: unknown) {
      if (!this.remote) return;
      const copy = structuredClone(data);
      if (peerLatency.ms > 0) {
        setTimeout(() => this.remote?.emit("data", copy), peerLatency.ms);
        return;
      }
      queueMicrotask(() => this.remote?.emit("data", copy));
    }

    close() {
      if (!this.open) return;
      this.open = false;
      this.emit("close");
      this.remote?.emit("close");
    }
  }

  class FakePeer {
    id: string;
    open = false;
    destroyed = false;
    private listeners = new Map<string, Listener[]>();

    constructor(id?: string) {
      this.id =
        typeof id === "string" && id.length > 0
          ? id
          : `STN-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      peerRegistry.set(this.id, {
        emit: (event, ...args) => this.emit(event, ...args),
        destroyed: false,
      });
      queueMicrotask(() => {
        if (this.destroyed) return;
        this.open = true;
        this.emit("open", this.id);
      });
    }

    on(event: string, cb: Listener): this {
      const bucket = this.listeners.get(event) ?? [];
      bucket.push(cb);
      this.listeners.set(event, bucket);
      return this;
    }

    emit(event: string, ...args: unknown[]) {
      this.listeners
        .get(event)
        ?.slice()
        .forEach((cb) => {
          cb(...args);
        });
    }

    connect(otherId: string): FakeDataConnection {
      const localConn = new FakeDataConnection(otherId);
      queueMicrotask(() => {
        const remote = peerRegistry.get(otherId);
        if (!remote || remote.destroyed) {
          localConn.emit("error", new Error(`peer ${otherId} not found`));
          return;
        }
        const remoteConn = new FakeDataConnection(this.id);
        localConn.pair(remoteConn);
        remote.emit("connection", remoteConn);
        queueMicrotask(() => {
          localConn.markOpen();
          remoteConn.markOpen();
        });
      });
      return localConn;
    }

    reconnect() {}

    destroy() {
      this.destroyed = true;
      const ctx = peerRegistry.get(this.id);
      if (ctx) ctx.destroyed = true;
      peerRegistry.delete(this.id);
    }
  }

  return { default: FakePeer };
});

import { NavballComponent } from "@ksp-gonogo/components";
import {
  DashboardItemContext,
  registerUplinkHandle,
  unregisterUplinkHandle,
} from "@ksp-gonogo/core";
import {
  TelemetryClient,
  TelemetryProvider,
  type TimelineStore,
  useCertainty,
  useObservedVantage,
  useStream,
  useStreamEvent,
  useTelemetryClientOptional,
  useTelemetryStore,
} from "@ksp-gonogo/sitrep-client";
import { Quality, Staleness, useUplinkRelay } from "@ksp-gonogo/sitrep-sdk";
import { makeMeta, StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen, waitFor, within } from "@ksp-gonogo/test-utils";
import { type ReactNode, useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SignalDelayReadout } from "../components/SignalDelayReadout";
import { HostJobs } from "../hosting/HostJobs";
import { PeerClientProvider } from "../peer/PeerClientContext";
import { PeerClientService } from "../peer/PeerClientService";
import { PeerHostService } from "../peer/PeerHostService";
import { getStationCredential } from "../peer/stationPeerId";
import { PeerTransport } from "../telemetry/PeerTransport";
import { SitrepPeerRelay } from "../telemetry/SitrepPeerRelay";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import { approveStation, testApprovals } from "../test/approveStation";
import { REVERT_TO_EDITOR } from "./fixtures/revertToEditor";

/**
 * Every `TelemetryProvider` this file mounts builds its own `ViewClock`, whose
 * frame loop reschedules itself forever: two or three mounted screens each turn
 * into a React update every 16ms, for the whole file, and nothing here needs
 * them. `SitrepPeerRelay` and the probes are driven by arrivals, and an arrival
 * mints its own frame through the provider's ingest subscription.
 *
 * So the loops are stopped. This is a CPU claim, not a determinism one, and the
 * difference matters: this file has failed on CI at 1855ms against `waitFor`'s
 * 1s budget, and stopping the loops does not make that assertion deterministic,
 * it only stops three screens burning the runner's time while it waits. A frame
 * pump driven from inside every `waitFor` was written first and then deleted,
 * because with it replaced by a no-op all fourteen tests still passed: the frame
 * that carries a relayed value is scheduled by the ingest, so driving the clock
 * cannot be what delivers it. A helper whose removal changes nothing is not
 * doing the job its name claims.
 *
 * Captured from inside the tree rather than by handing the providers a store the
 * test built, because how a provider builds its own store (the delay authority
 * it wires into the clock, the published processors it registers) is part of what
 * this file is proving works across the peer hop.
 */
const liveStores = new Set<TimelineStore>();

/** Hands its provider's own store out, and stops that provider's frame loop. */
function FrameSink(): null {
  const store = useTelemetryStore();
  useEffect(() => {
    liveStores.add(store);
    store.clock.suspendFrames();
  }, [store]);
  return null;
}

// Outside every describe, so it runs after their own teardown.
afterEach(async () => {
  // A station that has just joined is told the host holds no forecast, and that arrival draws one frame later, after a short test's body has returned.
  await act(async () => {
    await new Promise((drawn) => requestAnimationFrame(drawn));
  });
  liveStores.clear();
});

/** Renders a topic's sampled value + certainty as one comparable string. Reads through `TimelineStore.sample`, the exact surface `useDataValue`'s shim and every real widget read through. */
function Probe({ testId, topic }: { testId: string; topic: string }) {
  const valueReading = useStream<Record<string, unknown>>(topic);
  const value =
    valueReading.state === "observed" || valueReading.state === "held"
      ? valueReading.value
      : undefined;
  const store = useTelemetryStore();
  const certainty = useCertainty(store, topic);
  return (
    <div data-testid={testId}>
      {value === undefined ? "blank" : `${JSON.stringify(value)}|${certainty}`}
    </div>
  );
}

/** The command centre the frames in front of this screen were delayed from. */
function VantageProbe({ testId }: { testId: string }) {
  return <div data-testid={testId}>{useObservedVantage() ?? "none"}</div>;
}

function HostApp({
  client,
  peerHost,
  children,
}: {
  client: TelemetryClient;
  peerHost: PeerHostService;
  children?: ReactNode;
}) {
  return (
    <TelemetryProvider client={client}>
      <FrameSink />
      <SitrepPeerRelay peerHost={peerHost} />
      <Probe testId="host-orbit" topic="vessel.orbit" />
      <Probe testId="host-identity" topic="vessel.identity" />
      {children}
    </TelemetryProvider>
  );
}

/**
 * The station-side equivalent of `SitrepTelemetryProvider transport={new
 * PeerTransport(client)}`: built directly with `useState` (rather than
 * `SitrepTelemetryProvider`'s own mount-effect) so this test drives the real
 * `PeerTransport`/`TelemetryClient`/`TelemetryProvider` classes without also
 * pulling in `StationScreen`'s full screen tree.
 */
function StationApp({
  clientSvc,
  extraTopic,
  children,
}: {
  clientSvc: PeerClientService;
  /** A topic only this station reads, for the station-only-demand tests below. */
  extraTopic?: string;
  children?: ReactNode;
}) {
  const [telemetryClient] = useState(
    () => new TelemetryClient(new PeerTransport(clientSvc)),
  );
  return (
    <TelemetryProvider client={telemetryClient}>
      <FrameSink />
      <Probe testId="station-orbit" topic="vessel.orbit" />
      <Probe testId="station-identity" topic="vessel.identity" />
      <VantageProbe testId="station-vantage" />
      {extraTopic ? <Probe testId="station-extra" topic={extraTopic} /> : null}
      {children}
    </TelemetryProvider>
  );
}

/**
 * A station widget whose second read depends on its first: a device list names
 * an id, and the id names the downlink topic under a namespace whose keys only
 * exist at runtime. Nothing here knows it is on a station, and nothing outside
 * it knows the namespace.
 */
/** A domain no list, allowlist or first-party Uplink in this repo names. */
const UPLINK_DOMAIN = "thirdparty";

function ChainProbe() {
  const devicesReading = useStream<Array<{ id?: number }>>(
    `${UPLINK_DOMAIN}.devices`,
  );
  const devices =
    devicesReading.state === "observed" || devicesReading.state === "held"
      ? devicesReading.value
      : [];
  const id = devices[0]?.id;
  if (id === undefined)
    return <div data-testid="station-terminal">no devices detected</div>;
  return <DownlinkProbe id={id} />;
}

function DownlinkProbe({ id }: { id: number }) {
  // `useStreamEvent`, as a downlink widget does: a stream of chunks rather than a sticky value, and it subscribes the runtime-keyed topic verbatim.
  const [chunk, setChunk] = useState<string>("awaiting");
  useStreamEvent<{ chunk?: string }>(
    `${UPLINK_DOMAIN}.device.${id}`,
    (payload) => {
      setChunk(payload?.chunk ?? "awaiting");
    },
  );
  return <div data-testid="station-terminal">{chunk}</div>;
}

function StationChainApp({ clientSvc }: { clientSvc: PeerClientService }) {
  const [telemetryClient] = useState(
    () => new TelemetryClient(new PeerTransport(clientSvc)),
  );
  return (
    <TelemetryProvider client={telemetryClient}>
      <FrameSink />
      <ChainProbe />
    </TelemetryProvider>
  );
}

async function waitForHostPeerId(peerHost: PeerHostService): Promise<void> {
  if (peerHost.peerId) return;
  await new Promise<void>((resolve) => {
    const unsub = peerHost.onPeerIdChange((id) => {
      if (id) {
        unsub();
        resolve();
      }
    });
  });
}

/**
 * Connects a bare `PeerClientService` without mounting `StationApp`'s
 * `TelemetryProvider`: used by the command-RPC test below, which builds
 * its own standalone `PeerTransport`/`TelemetryClient` pair instead. Two
 * `TelemetryProvider`s mounted in the same test process (host's + a
 * station's) share the sitrep-client package's one module-level
 * `activeTelemetryClient` slot; the later mount's effect clobbers the
 * earlier one. In production this can't happen (host and station are
 * separate browser contexts), but in-process it means
 * `PeerHostService.handleSitrepCommand`'s `getActiveTelemetryClient()` would
 * resolve to whichever `TelemetryProvider` mounted last: the station's, not
 * the host's: turning a dispatched command into an infinite request/reply
 * loop (the "host" dispatches back through the station's own transport,
 * which sends it to the host again, forever). Keeping the command-RPC
 * test's station client un-rendered avoids ever mounting a second
 * `TelemetryProvider`.
 */
function StationNavballApp({ clientSvc }: { clientSvc: PeerClientService }) {
  const [telemetryClient] = useState(
    () => new TelemetryClient(new PeerTransport(clientSvc)),
  );
  return (
    <TelemetryProvider client={telemetryClient}>
      <DashboardItemContext.Provider value={{ instanceId: "nav-station" }}>
        <NavballComponent config={{}} id="nav-station" w={10} h={21} />
      </DashboardItemContext.Provider>
    </TelemetryProvider>
  );
}

async function connectStationService(
  peerHost: PeerHostService,
): Promise<PeerClientService> {
  const clientSvc = new PeerClientService();
  approveStation();
  act(() => clientSvc.connect(peerHost.shareCode));
  await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"));
  return clientSvc;
}

async function connectStation(
  peerHost: PeerHostService,
  extraTopic?: string,
): Promise<PeerClientService> {
  const clientSvc = new PeerClientService();
  render(<StationApp clientSvc={clientSvc} extraTopic={extraTopic} />);
  approveStation();
  act(() => clientSvc.connect(peerHost.shareCode));
  await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"));
  return clientSvc;
}

/**
 * Emits again until `arrived` holds, giving each emit its own short wait.
 *
 * `StubTransport.emit` drops a frame for a topic nobody has subscribed, and the
 * relay only taps the host's raw stream once a station's connection has been
 * observed, a React state update after the link reports connected. A frame
 * emitted in that gap is neither relayed nor cached for backfill, so a single
 * emit can be lost for good under load. Re-emitting the same sample is
 * idempotent for the readers.
 *
 * The emit sits outside `waitFor` on purpose: RTL turns the act environment off
 * for the length of a `waitFor`, and `act()` called inside one warns that the
 * environment is not configured to support it.
 */
async function emitUntilArrived(
  emit: () => void,
  arrived: () => void,
  timeout: number,
): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    act(emit);
    try {
      await waitFor(arrived, { timeout: 250 });
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
    }
  }
}

describe("station Sitrep-stream forwarding: two-screen proof", () => {
  const stationServices: PeerClientService[] = [];
  const hostServices: PeerHostService[] = [];

  afterEach(() => {
    // `svc.disconnect()` synchronously closes the underlying
    // `FakeDataConnection`, which ripples straight through to the paired
    // remote's "close" handler on `PeerHostService`: still-mounted at this
    // point (RTL's own auto-cleanup afterEach runs AFTER this describe
    // block's, so unmounting hasn't happened yet): firing
    // `SitrepPeerRelay`'s `onPeerDisconnect`-driven `setHasConnections`
    // outside any `act()` boundary. Wrap the teardown itself in `act()`
    // rather than reordering cleanup, since the whole point is tearing
    // down while still mounted (matches every other connected component
    // in this suite).
    act(() => {
      for (const svc of stationServices) svc.disconnect();
      for (const svc of hostServices) svc.stop();
    });
    stationServices.length = 0;
    hostServices.length = 0;
    localStorage.clear();
    peerRegistry.clear();
    peerLatency.ms = 0;
  });

  function setupHost(): {
    peerHost: PeerHostService;
    hostTransport: StubTransport;
    hostClient: TelemetryClient;
  } {
    const hostTransport = new StubTransport();
    const hostClient = new TelemetryClient(hostTransport);
    const peerHost = new PeerHostService();
    hostServices.push(peerHost);
    render(<HostApp client={hostClient} peerHost={peerHost} />);
    return { peerHost, hostTransport, hostClient };
  }

  it("relays a live frame to a station widget with the SAME value and certainty as the main screen", async () => {
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const clientSvc = await connectStation(peerHost);
    stationServices.push(clientSvc);

    // A "confirmed" sample: validAt/deliveredAt deep in the past relative
    // to real wall time, so both screens' ViewClocks classify it the same
    // way regardless of the small extra PeerJS-hop latency between them,
    // this is the delay-correctness claim from the plan's §5: a station
    // never sees a sample the host's own clock wouldn't already call
    // confirmed, because it never receives it any earlier than the host did.
    const pastUt = Date.now() / 1000 - 10_000;
    const emitOrbit = () =>
      hostTransport.emit(
        "vessel.orbit",
        { apoapsis: 100_000, periapsis: 80_000 },
        { validAt: pastUt, deliveredAt: pastUt },
      );

    /* Explicit windows, because these assert EVENTUAL CONSISTENCY and not
       latency: a full in-process peer handshake has to complete and a frame has
       to cross it. RTL's default is 1000ms, which is a latency budget nobody
       chose. The test's own budget is 30s, so 8s asserts the same thing
       without asserting a speed. If a frame genuinely stops arriving, this
       still fails, eight seconds later. */
    await emitUntilArrived(
      emitOrbit,
      () =>
        expect(screen.getByTestId("station-orbit").textContent).not.toBe(
          "blank",
        ),
      8000,
    );
    await waitFor(
      () =>
        expect(screen.getByTestId("host-orbit").textContent).not.toBe("blank"),
      { timeout: 8000 },
    );

    const hostText = screen.getByTestId("host-orbit").textContent;
    const stationText = screen.getByTestId("station-orbit").textContent;
    expect(stationText).toBe(hostText);
    expect(stationText).toContain("confirmed");
    expect(stationText).toContain("100000");
  });

  it("a station shows a known signal delay before the craft's first link report, as the main screen does", async () => {
    const hostTransport = new StubTransport();
    const peerHost = new PeerHostService();
    hostServices.push(peerHost);
    render(
      <HostApp client={new TelemetryClient(hostTransport)} peerHost={peerHost}>
        <div data-testid="host-delay">
          <SignalDelayReadout />
        </div>
      </HostApp>,
    );
    await peerHost.start();
    await waitForHostPeerId(peerHost);
    const clientSvc = new PeerClientService();
    stationServices.push(clientSvc);
    render(
      <StationApp clientSvc={clientSvc}>
        <div data-testid="station-delay">
          <SignalDelayReadout />
        </div>
      </StationApp>,
    );
    approveStation();
    act(() => clientSvc.connect(peerHost.shareCode));
    await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"));
    const read = (who: string) => screen.getByTestId(who).textContent;
    expect(read("host-delay")).toMatch(/awaiting/i);
    expect(read("station-delay")).toMatch(/awaiting/i);

    await emitUntilArrived(
      () => {
        hostTransport.emit(
          "commandCentre.roster",
          [
            {
              id: "ground:ksc",
              displayName: "KSC",
              kind: "GroundStation",
              active: true,
              isHome: true,
            },
          ],
          { vantage: "ground:ksc", validAt: 2_000, deliveredAt: 2_000 },
        );
        hostTransport.emit(
          "comms.delay",
          { oneWaySeconds: 60 },
          { vantage: "ground:ksc", validAt: 2_000, deliveredAt: 2_000 },
        );
      },
      () => expect(read("station-delay")).toMatch(/1\s*min/),
      8000,
    );
    await waitFor(() => expect(read("station-delay")).toBe(read("host-delay")));
    expect(read("station-delay")).not.toMatch(/awaiting|disconnected/i);
    // The clock both show by stands the whole delay behind from that first figure.
    expect(liveStores.size).toBe(2);
    for (const store of liveStores) {
      expect(store.clock.confirmedEdgeUt()).toBeLessThanOrEqual(2_000 - 59);
    }
  });

  it("a station that joins during a blackout reads the same delayed game time as the main screen", async () => {
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const station1 = await connectStation(peerHost);
    stationServices.push(station1);

    const oneWay = 27.4;
    const nowUt = Date.now() / 1000;
    /* The delay was last reported well before contact was lost, then the link went down and only readings made at the present kept arriving. */
    act(() => {
      hostTransport.emit(
        "comms.delay",
        { oneWaySeconds: oneWay },
        { validAt: nowUt - 120, deliveredAt: nowUt - 120 },
      );
    });
    await emitUntilArrived(
      () =>
        hostTransport.emit(
          "comms.delay",
          { oneWaySeconds: oneWay },
          { validAt: nowUt - 120, deliveredAt: nowUt - 120 },
        ),
      () => expect([...liveStores][1].clock.delaySeconds()).toBeCloseTo(oneWay),
      8000,
    );
    act(() => {
      hostTransport.emitRaw({
        type: "event",
        topic: "comms.delay",
        name: "subscribed",
        keyframeIntervalUt: 5,
      } as never);
      hostTransport.emit(
        "comms.delay",
        { oneWaySeconds: null },
        { validAt: nowUt - 30, deliveredAt: nowUt - 30 },
      );
      hostTransport.emit(
        "vessel.orbit",
        { apoapsis: 100_000, periapsis: 80_000 },
        { validAt: nowUt, deliveredAt: nowUt },
      );
    });

    const station2 = await connectStation(peerHost);
    stationServices.push(station2);
    await waitFor(() =>
      expect([...liveStores][2].clock.delaySeconds()).toBeCloseTo(oneWay),
    );

    const [hostStore, , joinedStore] = [...liveStores];
    const hostView = hostStore.clock.viewUt();
    const joinedView = joinedStore.clock.viewUt();
    expect(hostStore.clock.delaySeconds()).toBeCloseTo(oneWay);
    expect(joinedStore.clock.delaySeconds()).toBeCloseTo(oneWay);
    expect(Math.abs(joinedView - hostView)).toBeLessThan(1);
  });

  it("a station that joins during a blackout reads the delayed game time from its first finite reading", async () => {
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const station1 = await connectStation(peerHost);
    stationServices.push(station1);

    const oneWay = 27.4;
    const nowUt = Date.now() / 1000;
    const emitDelay = () =>
      hostTransport.emit(
        "comms.delay",
        { oneWaySeconds: oneWay },
        { validAt: nowUt - 120, deliveredAt: nowUt - 120 },
      );
    await emitUntilArrived(
      emitDelay,
      () => expect([...liveStores][1].clock.delaySeconds()).toBeCloseTo(oneWay),
      8000,
    );
    act(() => {
      hostTransport.emitRaw({
        type: "event",
        topic: "comms.delay",
        name: "subscribed",
        keyframeIntervalUt: 5,
      } as never);
      hostTransport.emit(
        "comms.delay",
        { oneWaySeconds: null },
        { validAt: nowUt - 30, deliveredAt: nowUt - 30 },
      );
      hostTransport.emit(
        "vessel.orbit",
        { apoapsis: 100_000, periapsis: 80_000 },
        { validAt: nowUt, deliveredAt: nowUt },
      );
    });

    /* Over a real link the snapshot, the station's subscribes and the replays they ask for arrive apart, not in one task. */
    peerLatency.ms = 15;
    const station2 = new PeerClientService();
    stationServices.push(station2);
    render(<StationApp clientSvc={station2} />);
    approveStation();
    const joinedStore = [...liveStores][2];
    let firstView = Number.NaN;
    let firstDelay = Number.NaN;
    const watch = setInterval(() => {
      if (!Number.isNaN(firstView)) return;
      const view = joinedStore.clock.viewUt();
      if (Number.isFinite(view)) {
        firstView = view;
        firstDelay = joinedStore.clock.delaySeconds();
      }
    }, 0);
    act(() => station2.connect(peerHost.shareCode));
    await waitFor(() => expect(firstView).not.toBeNaN(), { timeout: 8000 });
    clearInterval(watch);

    const hostView = [...liveStores][0].clock.viewUt();
    expect(firstDelay).toBeCloseTo(oneWay);
    /* The measured figure leads the replay, so a reading taken between two of the join's frames can see only that old frame and sit behind the main screen. What it must never do is run ahead, which is the undelayed game time. */
    expect(firstView - hostView).toBeLessThan(1);
  });

  it("backfills a late-connecting station immediately for a topic that stopped changing before it joined", async () => {
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    // Station 1 connects first: this is what starts SitrepPeerRelay's
    // eager subscription (v1: nothing is subscribed until at least one
    // station is connected).
    const station1 = await connectStation(peerHost);
    stationServices.push(station1);

    const pastUt = Date.now() / 1000 - 10_000;
    await emitUntilArrived(
      () =>
        hostTransport.emit(
          "vessel.identity",
          { name: "Kerbal X" },
          { validAt: pastUt, deliveredAt: pastUt },
        ),
      () =>
        expect(
          screen.getAllByTestId("station-identity")[0].textContent,
        ).not.toBe("blank"),
      8000,
    );

    // Station 2 connects mid-flight, AFTER vessel.identity last changed.
    // Without SitrepPeerRelay's per-connection backfill this would stay
    // blank forever: nothing re-emits vessel.identity after this point.
    const station2 = await connectStation(peerHost);
    stationServices.push(station2);

    await waitFor(() => {
      const probes = screen.getAllByTestId("station-identity");
      expect(probes).toHaveLength(2);
      expect(probes[1].textContent).not.toBe("blank");
      expect(probes[1].textContent).toBe(probes[0].textContent);
    });
  });

  it("a station that reloads reads the same command centre as the main screen and another station", async () => {
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const station1 = await connectStation(peerHost);
    stationServices.push(station1);

    const pastUt = Date.now() / 1000 - 10_000;
    const previous = "ground:Duna: Relay";
    const centre = "ground:Kerbin: KSC";
    const emitOrbit = (n: number, vantage: string) =>
      hostTransport.emit(
        "vessel.orbit",
        { apoapsis: 100_000 + n, periapsis: 80_000 },
        { validAt: pastUt + n, deliveredAt: pastUt + n, vantage },
      );
    await emitUntilArrived(
      () => emitOrbit(0, previous),
      () =>
        expect(screen.getAllByTestId("station-vantage")[0].textContent).toBe(
          previous,
        ),
      8000,
    );
    act(() => emitOrbit(1, previous));
    act(() => emitOrbit(2, centre));
    await waitFor(() =>
      expect(screen.getAllByTestId("station-vantage")[0].textContent).toBe(
        centre,
      ),
    );

    act(() => station1.disconnect());
    const reloaded = await connectStation(peerHost);
    stationServices.push(reloaded);

    await waitFor(() => {
      const probes = screen.getAllByTestId("station-orbit");
      expect(probes[probes.length - 1].textContent).not.toBe("blank");
    });
    await act(async () => {});
    const probes = screen.getAllByTestId("station-vantage");
    expect(probes[probes.length - 1].textContent).toBe(centre);
  });

  it("a station's TelemetryClient.dispatch(): the exact call useCommand's carried branch makes, reaches the host over the command RPC", async () => {
    const { peerHost, hostTransport } = setupHost();
    hostTransport.setCommandHandler((command, args) => ({ command, args }));
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const clientSvc = await connectStationService(peerHost);
    stationServices.push(clientSvc);

    const stationTransport = new PeerTransport(clientSvc);
    const stationClient = new TelemetryClient(stationTransport);

    const { result } = stationClient.dispatch("vessel.control.setSas", {
      enabled: true,
    });

    await expect(result).resolves.toEqual({
      command: "vessel.control.setSas",
      args: { enabled: true },
    });

    stationTransport.dispose();
    stationClient.dispose();
  });

  it("a command sent from a station after a load names the timeline the mod is on", async () => {
    const { peerHost, hostTransport } = setupHost();
    hostTransport.setCommandHandler((command) => ({ command }));
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const clientSvc = await connectStationService(peerHost);
    stationServices.push(clientSvc);
    const stationTransport = new PeerTransport(clientSvc);
    const stationClient = new TelemetryClient(stationTransport);
    let latest: unknown;
    const stopReading = stationClient.subscribe("vessel.orbit", (value) => {
      latest = value;
    });

    const sample = (marker: number, ut: number, timelineEpoch: number) =>
      hostTransport.emit(
        "vessel.orbit",
        { marker },
        { validAt: ut, deliveredAt: ut, timelineEpoch },
      );
    const gameState = (state: string, timelineEpoch: number) =>
      hostTransport.emitRaw({
        type: "game-state",
        state,
        scene: "FLIGHT",
        bootId: "run-a",
        timelineEpoch,
      });

    await emitUntilArrived(
      () => {
        gameState("ready", 0);
        sample(1, 1000, 0);
      },
      () => expect(latest).toMatchObject({ marker: 1 }),
      8000,
    );

    /* The order a load reaches the host in: the first sample of the new timeline can still read the game's old, later UT. */
    act(() => {
      gameState("loading", 0);
      hostTransport.emitRaw({
        type: "event",
        topic: "vessel.orbit",
        name: "timeline-reset",
        meta: makeMeta({ timelineEpoch: 1 }),
      });
      sample(2, 1030, 1);
      sample(3, 1000, 1);
      gameState("ready", 1);
    });
    let marker = 4;
    await emitUntilArrived(
      () => {
        marker += 1;
        sample(marker, 1000 + marker, 1);
      },
      () => expect(latest).toMatchObject({ marker }),
      8000,
    );

    const { result } = stationClient.dispatch("vessel.control.setSas", {
      enabled: true,
    });
    await result;

    expect(hostTransport.sentCommands.at(-1)).toMatchObject({
      seenBootId: "run-a",
      seenEpoch: 1,
    });

    stopReading();
    stationTransport.dispose();
    stationClient.dispose();
  });

  it("ends a recorded revert to the VAB on the craft open there and the clock the game went back to, as the main screen does", async () => {
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);
    const clientSvc = await connectStationService(peerHost);
    stationServices.push(clientSvc);
    render(<StationApp clientSvc={clientSvc} extraTopic="editor.craft" />);
    const stationStore = [...liveStores].at(-1);

    const loadStarts = REVERT_TO_EDITOR.findIndex(
      (m) => m.type === "game-state",
    );
    const flying = REVERT_TO_EDITOR.slice(0, loadStarts);
    await emitUntilArrived(
      () => {
        for (const frame of flying) hostTransport.emitRaw(frame);
      },
      () =>
        expect(screen.getByTestId("station-identity").textContent).toContain(
          "Pad Trial",
        ),
      8000,
    );

    expect(stationStore?.clock.viewUt()).toBeCloseTo(365.58, 1);
    for (const frame of REVERT_TO_EDITOR.slice(loadStarts)) {
      await act(async () => hostTransport.emitRaw(frame));
      stationStore?.clock.viewUt();
    }

    await waitFor(() =>
      expect(screen.getByTestId("station-extra").textContent).toContain(
        "Pad Trial Two",
      ),
    );
    expect(screen.getByTestId("station-identity").textContent).not.toContain(
      "Pad Trial",
    );
    expect(stationStore?.clock.viewUt()).toBeCloseTo(313.5, 1);
    await act(async () => {});
  });

  it("replies to a sitrep command over the dispatching station's own connection only, a second, idle station never sees it", async () => {
    // Targets the plan's §6 "two-client requestId namespaces" risk directly:
    // a copy-paste of `broadcast` for `PeerHostService.handleSitrepCommand`
    // instead of `conn.send` would leak this response to every connected
    // station, not just the one that asked. Two independently-constructed
    // `TelemetryClient`s each mint their own `requestId` counter starting at
    // "c0", so this also exercises the "two stations' identically-numbered
    // in-flight commands stay in separate namespaces" case the plan calls
    // out: a broadcast bug here wouldn't just leak, it would cross-deliver
    // one station's result under the other's very same in-flight id.
    const { peerHost, hostTransport } = setupHost();
    hostTransport.setCommandHandler((command, args) => ({ command, args }));
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const stationAService = await connectStationService(peerHost);
    stationServices.push(stationAService);
    const stationBService = await connectStationService(peerHost);
    stationServices.push(stationBService);

    const stationATransport = new PeerTransport(stationAService);
    const stationAClient = new TelemetryClient(stationATransport);
    const stationBTransport = new PeerTransport(stationBService);
    const stationBClient = new TelemetryClient(stationBTransport);

    const stationBResponses: unknown[] = [];
    const stationBErrors: unknown[] = [];
    const offResponse = stationBService.onSitrepCommandResponse(
      (requestId, result) => {
        stationBResponses.push({ requestId, result });
      },
    );
    const offError = stationBService.onSitrepCommandError(
      (requestId, code, message) => {
        stationBErrors.push({ requestId, code, message });
      },
    );

    // Station B is idle, it never dispatches anything. Only station A does.
    const { result } = stationAClient.dispatch("vessel.control.setSas", {
      enabled: true,
    });

    await expect(result).resolves.toEqual({
      command: "vessel.control.setSas",
      args: { enabled: true },
    });

    // Station B's own connection must never have received a reply to a request it never sent.
    expect(stationBResponses).toEqual([]);
    expect(stationBErrors).toEqual([]);

    offResponse();
    offError();
    stationATransport.dispose();
    stationAClient.dispose();
    stationBTransport.dispose();
    stationBClient.dispose();
  });
});

/**
 * A station's mounted widgets are the only thing that knows what a station
 * needs, and they know it at mount time. These prove that knowing it is enough:
 * no allowlist names the topic below, no per-Uplink rule mentions it, and
 * nothing on the main screen reads it.
 *
 * Observation vantage is deliberately absent from this mechanism.
 * `ChannelEngine.HandleSetVantage` keeps `SelectedVantage` on the
 * `ClientSession`, and the host has exactly one session, so two stations cannot
 * observe at two vantages over one relayed stream without a wire change. That
 * is separate work, not an oversight here.
 */
describe("station subscription intent reaches the mod", () => {
  const stationServices: PeerClientService[] = [];
  const hostServices: PeerHostService[] = [];

  afterEach(() => {
    act(() => {
      for (const svc of stationServices) svc.disconnect();
      for (const svc of hostServices) svc.stop();
    });
    stationServices.length = 0;
    hostServices.length = 0;
    localStorage.clear();
    peerRegistry.clear();
  });

  function setupHost(): {
    peerHost: PeerHostService;
    hostTransport: StubTransport;
    hostClient: TelemetryClient;
  } {
    const hostTransport = new StubTransport();
    const hostClient = new TelemetryClient(hostTransport);
    const peerHost = new PeerHostService();
    hostServices.push(peerHost);
    render(<HostApp client={hostClient} peerHost={peerHost} />);
    return { peerHost, hostTransport, hostClient };
  }

  const UPLINK_TOPIC = "thirdparty.readout";

  it("subscribes upstream for a topic only a station reads", async () => {
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const clientSvc = await connectStation(peerHost, UPLINK_TOPIC);
    stationServices.push(clientSvc);

    await waitFor(() =>
      expect(hostTransport.isSubscribed(UPLINK_TOPIC)).toBe(true),
    );

    const pastUt = Date.now() / 1000 - 10_000;
    act(() => {
      hostTransport.emit(
        UPLINK_TOPIC,
        { reading: 7 },
        { validAt: pastUt, deliveredAt: pastUt },
      );
    });

    await waitFor(() =>
      expect(screen.getByTestId("station-extra").textContent).toContain("7"),
    );
  });

  /** A station with a Navball, approved late, whose link has dropped and come back, with its SAS switch ready to press. */
  async function reconnectedNavballStation() {
    const { peerHost, hostTransport, hostClient } = setupHost();
    hostTransport.setCommandHandler(() => ({ ok: true }));
    /* Both screens mount in one process here, so the host's jobs connection is attached to keep the station's own client from being the one commands route through. */
    const jobs = new HostJobs();
    jobs.setClient(hostClient);
    peerHost.attachHostJobs(jobs);
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    testApprovals().revoke(`id-${getStationCredential()}`);
    const clientSvc = new PeerClientService();
    const view = render(<StationNavballApp clientSvc={clientSvc} />);
    act(() => clientSvc.connect(peerHost.shareCode));
    stationServices.push(clientSvc);
    await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"));
    act(() => clientSvc.sendStationInfo("Station SC66"));
    await waitFor(() => expect(clientSvc.getApproval()).toBe("pending"));
    act(() => approveStation());
    await waitFor(() => expect(clientSvc.getApproval()).toBe("approved"));

    const control = {
      sas: false,
      sasMode: 0,
      rcs: false,
      precisionControl: false,
      gear: false,
      brakes: false,
      lights: false,
      throttle: 0,
    };
    const pastUt = Date.now() / 1000 - 10_000;
    const emitFlight = (offset: number) => {
      const at = { validAt: pastUt + offset, deliveredAt: pastUt + offset };
      hostTransport.emitRaw({
        type: "game-state",
        state: "ready",
        scene: "FLIGHT",
        bootId: "run-a",
        timelineEpoch: 0,
      });
      hostTransport.emit("comms.link", { connected: true }, at);
      hostTransport.emit("comms.delay", { oneWaySeconds: 0, source: 1 }, at);
      hostTransport.emit("vessel.control", control, at);
    };
    const sasSwitch = () => screen.getByRole("group", { name: "Toggle SAS" });
    const sasButton = () =>
      within(sasSwitch()).getByRole("button", { name: "ON" });

    act(() => peerHost.closeAllConnections());
    await waitFor(() =>
      expect(clientSvc.getConnStatus()).not.toBe("connected"),
    );
    await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"), {
      timeout: 8000,
    });
    await emitUntilArrived(
      () => emitFlight(1),
      // Drawn from the first render, and dimmed and unpressable until its state has been read
      () => expect(sasButton().getAttribute("aria-disabled")).toBeNull(),
      8000,
    );
    return { hostTransport, hostClient, jobs, view, sasSwitch, sasButton };
  }

  it("a station's SAS press on its Navball reaches the host's command sink after the station was approved late and reconnected", async () => {
    const { hostTransport, view, sasButton } =
      await reconnectedNavballStation();
    expect(document.body.textContent).not.toMatch(/OFFLINE/);

    act(() => {
      sasButton().click();
    });
    await waitFor(() =>
      expect(hostTransport.sentCommands.map((c) => c.command)).toContain(
        "vessel.control.setSas",
      ),
    );
    // The stub never answers the press, so the in-flight clock keeps ticking past the body
    act(() => view.unmount());
  });

  it("a station's SAS press says it was never sent while the host has no connection for commands, and the next one goes", async () => {
    const { hostTransport, hostClient, jobs, view, sasSwitch, sasButton } =
      await reconnectedNavballStation();
    jobs.setClient(undefined);

    act(() => sasButton().click());
    await waitFor(() =>
      expect(sasSwitch().getAttribute("data-command-edge")).toBe("warn"),
    );
    expect(document.body.textContent).toContain("Toggle SAS: never sent.");
    expect(hostTransport.sentCommands).toEqual([]);

    jobs.setClient(hostClient);
    act(() => sasButton().click());
    await waitFor(() =>
      expect(hostTransport.sentCommands.map((c) => c.command)).toEqual([
        "vessel.control.setSas",
      ]),
    );
    await waitFor(() =>
      expect(document.body.textContent).not.toContain("never sent"),
    );
    act(() => view.unmount());
  });

  it("drops the upstream subscription when the last station wanting it goes", async () => {
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const clientSvc = await connectStation(peerHost, UPLINK_TOPIC);
    stationServices.push(clientSvc);
    await waitFor(() =>
      expect(hostTransport.isSubscribed(UPLINK_TOPIC)).toBe(true),
    );

    act(() => {
      clientSvc.disconnect();
    });

    await waitFor(() =>
      expect(hostTransport.isSubscribed(UPLINK_TOPIC)).toBe(false),
    );
    // The host's own reads are untouched by a station leaving.
    expect(hostTransport.isSubscribed("vessel.orbit")).toBe(true);
  });

  it("sends a station the frames of the topics its widgets read, and of no other", async () => {
    const { peerHost, hostTransport, hostClient } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const first = `${UPLINK_DOMAIN}.first`;
    const second = `${UPLINK_DOMAIN}.second`;
    const busy = `${UPLINK_DOMAIN}.busy`;
    // The host reads all three itself, so each reaches its stream whatever a station asks for.
    const releases = [first, second, busy].map((topic) =>
      hostClient.subscribe(topic, () => {}),
    );

    const clientSvc = new PeerClientService();
    stationServices.push(clientSvc);
    const received: string[] = [];
    clientSvc.onSitrepFrame((message) => {
      if (message.type === "stream-data") received.push(message.topic);
    });
    const telemetryClient = new TelemetryClient(new PeerTransport(clientSvc));
    const station = (topics: readonly string[]) => (
      <TelemetryProvider client={telemetryClient}>
        <FrameSink />
        {topics.map((topic) => (
          <Probe key={topic} testId={topic} topic={topic} />
        ))}
      </TelemetryProvider>
    );
    const view = render(station([first]));
    approveStation();
    act(() => clientSvc.connect(peerHost.shareCode));
    await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"));
    await waitFor(() => expect(hostTransport.isSubscribed(first)).toBe(true));
    /* Read by the station's own store and client, with no widget naming them. */
    for (const topic of [
      "comms.link",
      "system.dataRates",
      "ksp.activeVessel",
    ]) {
      await waitFor(() => expect(hostTransport.isSubscribed(topic)).toBe(true));
    }

    let at = Date.now() / 1000 - 10_000;
    const emitAll = () => {
      at += 1;
      for (const topic of [busy, second, first]) {
        hostTransport.emit(topic, { at }, { validAt: at, deliveredAt: at });
      }
    };
    await emitUntilArrived(
      emitAll,
      () => expect(received).toContain(first),
      5_000,
    );
    expect(received).not.toContain(busy);
    expect(received).not.toContain(second);

    view.rerender(station([first, second]));
    await waitFor(() =>
      expect(screen.getByTestId(second).textContent).not.toBe("blank"),
    );
    received.length = 0;
    await emitUntilArrived(
      emitAll,
      () => expect(received).toContain(second),
      5_000,
    );
    expect(received).not.toContain(busy);

    for (const release of releases) release();
  });

  it("delivers a topic the host was ALREADY holding when the station asked", async () => {
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    // The host reads this one itself, and the only frame for it arrives BEFORE
    // any station exists. Every other test in this file emits AFTER the
    // station has connected, which is why none of them exercise this path.
    // `client.subscribe` for an already-held topic sends no wire subscribe
    // and re-emits no frame, so if the relay's cache didn't already hold this
    // value from before the station connected, the mod would never be asked
    // again and the station would stay blank forever.
    const pastUt = Date.now() / 1000 - 10_000;
    act(() => {
      hostTransport.emit(
        "vessel.orbit",
        { apoapsis: 250_000, periapsis: 240_000 },
        { validAt: pastUt, deliveredAt: pastUt },
      );
    });

    const clientSvc = await connectStation(peerHost, "vessel.orbit");
    stationServices.push(clientSvc);

    await waitFor(() =>
      expect(screen.getAllByTestId("station-extra")[0]?.textContent).toContain(
        "250000",
      ),
    );
  });

  it("resolves a two-hop chain whose first hop went quiet before the station connected", async () => {
    // The shape a terminal-style widget has, and the one thing that could still
    // have broken when the relay stopped mirroring a device list into a
    // per-device subscription: the station reads the list, picks an id off it,
    // and only then knows which downlink topic to subscribe. Miss the first hop
    // and the widget resolves no id and renders "no devices", an absence stated
    // as a fact.
    //
    // The only frame for the first hop is emitted before the station exists, so this passes on the relay cache rather than on the mod re-emitting.
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const pastUt = Date.now() / 1000 - 10_000;
    act(() => {
      hostTransport.emitRaw({
        type: "stream-data",
        topic: `${UPLINK_DOMAIN}.devices`,
        payload: [{ id: 7, tag: "lander" }],
        meta: {
          source: "test",
          validAt: pastUt,
          seq: 0,
          deliveredAt: pastUt,
          vantage: "test",
          quality: Quality.OnRails,
          active: false,
          staleness: Staleness.Fresh,
          timelineEpoch: 0,
        },
      });
    });

    const clientSvc = new PeerClientService();
    render(<StationChainApp clientSvc={clientSvc} />);
    approveStation();
    act(() => clientSvc.connect(peerHost.shareCode));
    await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"));
    stationServices.push(clientSvc);

    // Second hop: the station worked out the id for itself and subscribed the downlink, with nothing namespace-shaped anywhere between it and the mod.
    await waitFor(() =>
      expect(hostTransport.isSubscribed(`${UPLINK_DOMAIN}.device.7`)).toBe(
        true,
      ),
    );

    act(() => {
      hostTransport.emit(
        `${UPLINK_DOMAIN}.device.7`,
        { id: 7, chunk: "boot ok" },
        { validAt: pastUt, deliveredAt: pastUt },
      );
    });
    await waitFor(() =>
      expect(screen.getByTestId("station-terminal").textContent).toContain(
        "boot ok",
      ),
    );
  });

  it("backfills a station that subscribes a topic which last changed before it asked", async () => {
    const { peerHost, hostTransport } = setupHost();
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const first = await connectStation(peerHost, UPLINK_TOPIC);
    stationServices.push(first);
    await waitFor(() =>
      expect(hostTransport.isSubscribed(UPLINK_TOPIC)).toBe(true),
    );

    const pastUt = Date.now() / 1000 - 10_000;
    act(() => {
      hostTransport.emit(
        UPLINK_TOPIC,
        { reading: 11 },
        { validAt: pastUt, deliveredAt: pastUt },
      );
    });
    await waitFor(() =>
      expect(screen.getAllByTestId("station-extra")[0]?.textContent).toContain(
        "11",
      ),
    );

    // A second station asks for the same topic after it went quiet. The host is
    // already subscribed, so no new frame is coming; only a replay reaches it.
    const second = await connectStation(peerHost, UPLINK_TOPIC);
    stationServices.push(second);

    await waitFor(() => {
      const probes = screen.getAllByTestId("station-extra");
      expect(probes).toHaveLength(2);
      expect(probes[1]?.textContent).toContain("11");
    });
  });
});

/**
 * An Uplink's own method calls, made from a station. The widget below reaches
 * the seam the way an outside author would: `useUplinkRelay` off
 * `@ksp-gonogo/sitrep-sdk`, with nothing imported from the app, no per-Uplink
 * entry anywhere, and no knowledge of which screen it is on.
 */
describe("an Uplink's own methods, called from a station", () => {
  const stationServices: PeerClientService[] = [];
  const hostServices: PeerHostService[] = [];

  afterEach(() => {
    act(() => {
      for (const svc of stationServices) svc.disconnect();
      for (const svc of hostServices) svc.stop();
    });
    stationServices.length = 0;
    hostServices.length = 0;
    unregisterUplinkHandle("fixture-uplink");
    localStorage.clear();
    peerRegistry.clear();
  });

  /**
   * The whole of the fixture Uplink's client. Imports the sdk and nothing else,
   * which is the point: an outside author has no other option.
   */
  function FixtureWidget({ onAnswer }: { onAnswer: (value: unknown) => void }) {
    const relay = useUplinkRelay("fixture-uplink");
    useEffect(() => {
      let live = true;
      relay("describe", { detail: "cameras" })
        .then((value) => {
          if (live) onAnswer(value);
        })
        .catch((err: Error) => {
          if (live) onAnswer(`rejected: ${err.message}`);
        });
      return () => {
        live = false;
      };
    }, [relay, onAnswer]);
    return null;
  }

  function StationWithFixture({
    clientSvc,
    onAnswer,
  }: {
    clientSvc: PeerClientService;
    onAnswer: (value: unknown) => void;
  }) {
    return (
      <PeerClientProvider client={clientSvc}>
        <FixtureWidget onAnswer={onAnswer} />
      </PeerClientProvider>
    );
  }

  it("reaches the handle registered on the HOST, with no per-Uplink wiring on either screen", async () => {
    const peerHost = new PeerHostService();
    hostServices.push(peerHost);
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const calls: Array<{ method: string; args: unknown }> = [];
    registerUplinkHandle("fixture-uplink", {
      relay: (method: string, args: unknown) => {
        calls.push({ method, args });
        return Promise.resolve({ cameras: [1, 2] });
      },
    });

    const clientSvc = new PeerClientService();
    stationServices.push(clientSvc);
    const answers: unknown[] = [];
    render(
      <StationWithFixture
        clientSvc={clientSvc}
        onAnswer={(value) => answers.push(value)}
      />,
    );
    approveStation();
    act(() => clientSvc.connect(peerHost.shareCode));
    await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"));

    // The widget mounts before the link is up, so its first attempt is
    // rejected and the status edge re-fires the effect. That retry is the
    // answer, and getting it without the Uplink writing a retry is the point.
    await waitFor(() => expect(answers.at(-1)).toEqual({ cameras: [1, 2] }));
    expect(calls.at(-1)).toEqual({
      method: "describe",
      args: { detail: "cameras" },
    });
  });

  it("rejects rather than hanging when the Uplink has no handle on the host", async () => {
    const peerHost = new PeerHostService();
    hostServices.push(peerHost);
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const clientSvc = new PeerClientService();
    stationServices.push(clientSvc);
    const answers: unknown[] = [];
    render(
      <StationWithFixture
        clientSvc={clientSvc}
        onAnswer={(value) => answers.push(value)}
      />,
    );
    approveStation();
    act(() => clientSvc.connect(peerHost.shareCode));
    await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"));

    // Once connected the host answers, and its answer is the named refusal rather than silence: an Uplink whose handle never registered can say so.
    await waitFor(() =>
      expect(String(answers.at(-1))).toContain("no relay handle registered"),
    );
  });

  it("calls the handle directly on a screen with no peer client, same code in the widget", async () => {
    const calls: string[] = [];
    registerUplinkHandle("fixture-uplink", {
      relay: (method: string) => {
        calls.push(method);
        return Promise.resolve("local");
      },
    });

    const answers: unknown[] = [];
    render(<FixtureWidget onAnswer={(value) => answers.push(value)} />);

    await waitFor(() => expect(answers).toEqual(["local"]));
    expect(calls).toEqual(["describe"]);
  });
});

/**
 * Turn credentials for an Uplink opening a media connection from a station. A
 * station cannot fetch its own: the relay that issues them is reachable from
 * the main screen, and the loopback address the main screen uses resolves on a
 * station to the station itself. So the host broadcasts them, and this is the
 * read an Uplink makes.
 */
/** The provider renders its children bare until its client is built, and a probe needs the client. */
function ProviderReady({ children }: { children: ReactNode }) {
  return useTelemetryClientOptional() ? children : null;
}

describe("a game restart seen from a station", () => {
  const services: Array<{ stop?: () => void; disconnect?: () => void }> = [];

  afterEach(() => {
    act(() => {
      for (const svc of services) {
        svc.disconnect?.();
        svc.stop?.();
      }
    });
    services.length = 0;
    localStorage.clear();
    peerRegistry.clear();
  });

  function RestartableHost({
    first,
    peerHost,
    restartRef,
  }: {
    first: TelemetryClient;
    peerHost: PeerHostService;
    restartRef: { current: (next: TelemetryClient) => void };
  }) {
    const [client, setClient] = useState(first);
    restartRef.current = setClient;
    return <HostApp client={client} peerHost={peerHost} />;
  }

  function StationThroughProvider({ svc }: { svc: PeerClientService }) {
    const [transport, setTransport] = useState<PeerTransport | null>(null);
    useEffect(() => {
      const t = new PeerTransport(svc);
      setTransport(t);
      return () => {
        t.dispose();
        setTransport(null);
      };
    }, [svc]);
    if (!transport) return null;
    return (
      <SitrepTelemetryProvider transport={transport}>
        <ProviderReady>
          <FrameSink />
          <Probe testId="station-orbit" topic="vessel.orbit" />
        </ProviderReady>
      </SitrepTelemetryProvider>
    );
  }

  it("shows the new game's values without a reload, though its timeline epoch is lower than the old game's", async () => {
    const firstTransport = new StubTransport();
    const restartRef: { current: (next: TelemetryClient) => void } = {
      current: () => {},
    };
    const peerHost = new PeerHostService();
    services.push(peerHost);
    render(
      <RestartableHost
        first={new TelemetryClient(firstTransport)}
        peerHost={peerHost}
        restartRef={restartRef}
      />,
    );
    await peerHost.start();
    await waitForHostPeerId(peerHost);

    const svc = new PeerClientService();
    services.push(svc);
    render(<StationThroughProvider svc={svc} />);
    approveStation();
    act(() => svc.connect(peerHost.shareCode));
    await waitFor(() => expect(svc.getConnStatus()).toBe("connected"));

    const pastUt = Date.now() / 1000 - 10_000;
    await emitUntilArrived(
      () =>
        firstTransport.emit(
          "vessel.orbit",
          { apoapsis: 100_000, periapsis: 80_000 },
          { validAt: pastUt, deliveredAt: pastUt, timelineEpoch: 5 },
        ),
      () =>
        expect(screen.getByTestId("station-orbit").textContent).toContain(
          "100000",
        ),
      8000,
    );

    const secondTransport = new StubTransport();
    act(() => {
      restartRef.current(new TelemetryClient(secondTransport));
    });
    await emitUntilArrived(
      () =>
        secondTransport.emit(
          "vessel.orbit",
          { apoapsis: 200_000, periapsis: 150_000 },
          { validAt: pastUt, deliveredAt: pastUt, timelineEpoch: 0 },
        ),
      () =>
        expect(screen.getByTestId("station-orbit").textContent).toContain(
          "200000",
        ),
      8000,
    );
  });
});
