/**
 * A station left open while the game is restarted, with nobody telling it to
 * start over: the host page was reloaded around the restart, so the host it
 * joins again never held the earlier game. The station learns of the new run
 * from the game's state alone, and has to drop what it holds of the old one.
 *
 * Real `PeerHostService`, `PeerClientService`, `SitrepPeerRelay`,
 * `PeerTransport` and `TelemetryClient` over an in-process PeerJS stand-in; the
 * host's link to the mod is a `StubTransport`.
 */

// ---------------------------------------------------------------------------
// Fake PeerJS: bidirectional in-process mock (adapted from the retired
// recorded-fixture harness at `cb96f069^`). Two `FakePeer`s in the same
// process find each other by id through `peerRegistry`; `peer.connect(id)`
// pairs `FakeDataConnection`s so `send()` on one side lands in the other's
// `"data"` listener: close enough to real PeerJS to exercise the real
// `PeerHostService`/`PeerClientService` classes without any WebRTC.
// ---------------------------------------------------------------------------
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

import { useTelemetry } from "@ksp-gonogo/core";
import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  act,
  probeText,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeerClientService } from "../peer/PeerClientService";
import { PeerHostService } from "../peer/PeerHostService";
import { PeerTransport } from "../telemetry/PeerTransport";
import { SitrepPeerRelay } from "../telemetry/SitrepPeerRelay";
import { SitrepTelemetryProvider } from "../telemetry/SitrepTelemetryProvider";
import { approveStation } from "../test/approveStation";

function Throttle() {
  const reading = useTelemetry("vessel.control");
  const throttle =
    reading.state === "observed" || reading.state === "held"
      ? probeText(reading.value.throttle)
      : reading.state;
  return <div data-testid="station-throttle">{throttle}</div>;
}

function HostApp({
  client,
  peerHost,
}: {
  client: TelemetryClient;
  peerHost: PeerHostService;
}) {
  return (
    <TelemetryProvider client={client}>
      <SitrepPeerRelay peerHost={peerHost} />
    </TelemetryProvider>
  );
}

function StationApp({ clientSvc }: { clientSvc: PeerClientService }) {
  const [transport] = useState(() => new PeerTransport(clientSvc));
  const [schemaSeen, setSchemaSeen] = useState(false);
  useEffect(() => clientSvc.onSchema(() => setSchemaSeen(true)), [clientSvc]);
  if (!schemaSeen) return null;
  return (
    <SitrepTelemetryProvider transport={transport}>
      <Throttle />
    </SitrepTelemetryProvider>
  );
}

/** A host page on one run of the game, saying the game is in flight. */
async function hostPage(bootId: string) {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const peerHost = new PeerHostService();
  const view = render(<HostApp client={client} peerHost={peerHost} />);
  await peerHost.start();
  act(() =>
    transport.emitRaw({
      type: "game-state",
      state: "ready",
      scene: "FLIGHT",
      bootId,
      timelineEpoch: 0,
    }),
  );
  return { transport, peerHost, view };
}

const throttleReads = (text: string) =>
  waitFor(
    () => expect(screen.getByTestId("station-throttle").textContent).toBe(text),
    { timeout: 8000 },
  );

describe("a station left open while the host page is reloaded around a game restart", () => {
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

  it("reads the new game, whose timeline counts from zero again", async () => {
    const first = await hostPage("run-a");
    services.push(first.peerHost);
    const clientSvc = new PeerClientService();
    services.push(clientSvc);
    render(<StationApp clientSvc={clientSvc} />);
    approveStation();
    act(() => clientSvc.connect(first.peerHost.shareCode));
    await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"));
    await waitFor(() =>
      expect(first.transport.isSubscribed("vessel.control")).toBe(true),
    );
    act(() =>
      first.transport.emit(
        "vessel.control",
        { throttle: 0.75 },
        { timelineEpoch: 5, validAt: 5000, deliveredAt: 5000 },
      ),
    );
    await throttleReads("0.75");

    /* The host page goes, and comes back to a game that was restarted meanwhile. */
    act(() => {
      first.view.unmount();
      first.peerHost.stop();
    });
    const second = await hostPage("run-b");
    services.push(second.peerHost);
    approveStation();
    act(() => clientSvc.connect(second.peerHost.shareCode));
    await waitFor(() => expect(clientSvc.getConnStatus()).toBe("connected"));
    await waitFor(() =>
      expect(second.transport.isSubscribed("vessel.control")).toBe(true),
    );
    act(() =>
      second.transport.emit(
        "vessel.control",
        { throttle: 0.2 },
        { timelineEpoch: 1, validAt: 100, deliveredAt: 100 },
      ),
    );

    await throttleReads("0.2");
    await act(async () => {});
  });
});
