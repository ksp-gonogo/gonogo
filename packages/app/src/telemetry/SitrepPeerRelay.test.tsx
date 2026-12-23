import {
  TelemetryClient,
  TelemetryProvider,
  type TimelineStore,
  useTelemetryStore,
} from "@ksp-gonogo/sitrep-client";
import type { Meta, ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import { Quality, Staleness } from "@ksp-gonogo/sitrep-sdk";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, waitFor } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import type { SitrepSubscriptionSink } from "../peer/PeerHostService";
import type { PeerMessage } from "../peer/protocol";
import { asHostService } from "../test/peerFakes";
import { REPLAY_RUN_BYTES } from "./relayRuns";
import { SitrepPeerRelay } from "./SitrepPeerRelay";

function makeMeta(overrides: Partial<Meta> = {}): Meta {
  return {
    source: "test",
    validAt: 0,
    seq: 0,
    deliveredAt: 0,
    vantage: "test",
    quality: Quality.OnRails,
    active: false,
    staleness: Staleness.Fresh,
    timelineEpoch: 0,
    ...overrides,
  };
}

/**
 * Duck-typed fake `PeerHostService`: exposes only the surface
 * `SitrepPeerRelay` touches (`getConnectedPeerIds`/`onPeerConnect`/
 * `onPeerDisconnect`/`broadcast`/`sendToPeer`/`attachSitrepSink`), plus
 * test-only drivers. `claim`/`release` stand in for a station's
 * `sitrep-subscribe`, refcounted per topic exactly as `retainSitrepSub` does,
 * because after the eager carried list went away that is the only route by
 * which any topic reaches the mod.
 */
function makeFakeHost() {
  const connected = new Set<string>();
  const connectListeners = new Set<(id: string) => void>();
  const disconnectListeners = new Set<(id: string) => void>();
  const broadcasts: PeerMessage[] = [];
  /** What went to every peer whatever its vantage, which is what a frame carrying no vantage must do. */
  const allBroadcasts: PeerMessage[] = [];
  const sentToPeer: Array<{ peerId: string; msg: PeerMessage }> = [];
  const claims = new Map<string, { refCount: number; unsub: () => void }>();
  let sink: SitrepSubscriptionSink | null = null;

  return {
    getConnectedPeerIds: () => Array.from(connected),
    onPeerConnect: (cb: (id: string) => void) => {
      connectListeners.add(cb);
      return () => connectListeners.delete(cb);
    },
    onPeerDisconnect: (cb: (id: string) => void) => {
      disconnectListeners.add(cb);
      return () => disconnectListeners.delete(cb);
    },
    broadcast: (msg: PeerMessage) => {
      broadcasts.push(msg);
      allBroadcasts.push(msg);
    },
    // Sitrep frames go out per vantage, so the relay reaches the host through
    // this rather than `broadcast`. Every connection in these tests reads from
    // the host's own session, so recording it in the same place keeps what
    // `broadcasts` means: the frames the stations were sent.
    broadcastToVantage: (_vantage: string, msg: PeerMessage) => {
      broadcasts.push(msg);
    },
    broadcastToReaders: (_vantage: string, topic: string, msg: PeerMessage) => {
      if (claims.has(topic)) broadcasts.push(msg);
    },
    sendToPeer: (peerId: string, msg: PeerMessage) => {
      sentToPeer.push({ peerId, msg });
    },
    attachSitrepSink: (next: SitrepSubscriptionSink) => {
      sink = next;
      return () => {
        if (sink === next) sink = null;
      };
    },
    connectPeer(id: string) {
      connected.add(id);
      for (const cb of connectListeners) cb(id);
    },
    disconnectPeer(id: string) {
      connected.delete(id);
      for (const cb of disconnectListeners) cb(id);
    },
    /** A station says it is reading `topic`. */
    claim(topic: string) {
      const existing = claims.get(topic);
      if (existing) {
        existing.refCount += 1;
        return;
      }
      const unsub = sink?.subscribe(topic);
      if (unsub) claims.set(topic, { refCount: 1, unsub });
    },
    /** That station stops reading it. */
    release(topic: string) {
      const entry = claims.get(topic);
      if (!entry) return;
      entry.refCount -= 1;
      if (entry.refCount > 0) return;
      entry.unsub();
      claims.delete(topic);
    },
    cachedFrames(topic: string) {
      return sink?.cachedFrames(topic) ?? [];
    },
    history(topic: string, fromUt: number, toUt: number) {
      return sink?.history?.(topic, fromUt, toUt) ?? [];
    },
    broadcasts,
    allBroadcasts,
    sentToPeer,
  };
}

function renderRelay(peerHost: ReturnType<typeof makeFakeHost>) {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const view = render(
    <TelemetryProvider client={client}>
      <SitrepPeerRelay peerHost={asHostService(peerHost)} />
    </TelemetryProvider>,
  );
  return { transport, client, view };
}

describe("SitrepPeerRelay", () => {
  it("subscribes to nothing and broadcasts nothing when no station is connected", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    expect(transport.isSubscribed("vessel.orbit")).toBe(false);
    expect(peerHost.broadcasts).toEqual([]);
    /* The roster IS held, by the provider rather than the relay: the host's own
       store reads every topic's delay lane off it. */
    expect(transport.isSubscribed("system.uplinks")).toBe(true);

    view.unmount();
  });

  it("holds the bootstrap floor and nothing else for a station with nothing mounted", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    await waitFor(() =>
      // The roster, so the station can find out which bundles to load. It is
      // core's own channel, so pinning it privileges no mod.
      expect(transport.isSubscribed("system.uplinks")).toBe(true),
    );
    // Nothing else, however commonplace: a station reads `vessel.orbit` because a widget on it asked, not because it is a well-known topic.
    expect(transport.isSubscribed("vessel.orbit")).toBe(false);
    expect(transport.isSubscribed("trackingStation.bodies")).toBe(false);

    /* The roster outlives the station, because the provider holds it for the
       host's own delay lanes, so the relay letting go shows as it no longer
       forwarding the frames that keep arriving. */
    act(() => peerHost.disconnectPeer("station-a"));
    const broadcastsAtDisconnect = peerHost.broadcasts.length;
    act(() => transport.emit("system.uplinks", { uplinks: [] }));
    expect(transport.isSubscribed("system.uplinks")).toBe(true);
    expect(peerHost.broadcasts).toHaveLength(broadcastsAtDisconnect);

    view.unmount();
  });

  it("subscribes a topic no list names once a station says it is reading it", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("thirdparty.readout"));
    await waitFor(() =>
      expect(transport.isSubscribed("thirdparty.readout")).toBe(true),
    );

    act(() => peerHost.release("thirdparty.readout"));
    await waitFor(() =>
      expect(transport.isSubscribed("thirdparty.readout")).toBe(false),
    );

    view.unmount();
  });

  it("reaches a topic under a dynamic namespace through the same path, with no per-namespace code in between", async () => {
    /*
     * A runtime-keyed topic is not a special case: the station's widget
     * subscribes it like any other, and the relay knows nothing about the
     * namespace.
     */
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => {
      peerHost.claim("thirdparty.devices");
      peerHost.claim("thirdparty.device.7");
    });
    await waitFor(() => {
      expect(transport.isSubscribed("thirdparty.devices")).toBe(true);
      expect(transport.isSubscribed("thirdparty.device.7")).toBe(true);
    });
    // And no device the station is not watching: nothing here enumerates them.
    expect(transport.isSubscribed("thirdparty.device.9")).toBe(false);

    act(() => {
      transport.emit("thirdparty.device.7", { id: 7, chunk: "boot ok" });
    });
    await waitFor(() =>
      expect(
        peerHost.broadcasts.some(
          (m) =>
            m.type === "sitrep-frame" &&
            m.message.type === "stream-data" &&
            m.message.topic === "thirdparty.device.7",
        ),
      ).toBe(true),
    );

    view.unmount();
  });

  it("relays a stream-data frame verbatim to connected stations via broadcast", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("vessel.orbit"));
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.orbit")).toBe(true),
    );

    act(() => {
      transport.emit(
        "vessel.orbit",
        { apoapsis: 100_000 },
        { validAt: 5, deliveredAt: 6 },
      );
    });

    await waitFor(() => expect(peerHost.broadcasts).toHaveLength(1));
    expect(peerHost.broadcasts[0]).toMatchObject({
      type: "sitrep-frame",
      message: {
        type: "stream-data",
        topic: "vessel.orbit",
        payload: { apoapsis: 100_000 },
        meta: { validAt: 5, deliveredAt: 6 },
      },
    });

    view.unmount();
  });

  it("tells a newly-connecting station comms.delay and no other cached topic, via sendToPeer, never broadcast", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("vessel.orbit"));
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.orbit")).toBe(true),
    );

    act(() => {
      transport.emit(
        "vessel.orbit",
        { apoapsis: 42 },
        { validAt: 1, deliveredAt: 1 },
      );
      transport.emit(
        "comms.delay",
        { oneWaySeconds: 4 },
        { validAt: 1, deliveredAt: 1 },
      );
    });
    await waitFor(() => expect(peerHost.broadcasts.length).toBeGreaterThan(0));
    const broadcastCountBeforeSecondConnect = peerHost.broadcasts.length;

    act(() => peerHost.connectPeer("station-b"));

    const topicsSent = () =>
      peerHost.sentToPeer.flatMap((e) =>
        e.peerId === "station-b" &&
        e.msg.type === "sitrep-frame" &&
        e.msg.message.type === "stream-data"
          ? [e.msg.message.topic]
          : [],
      );
    await waitFor(() => expect(topicsSent()).toEqual(["comms.delay"]));
    // The backfill is a per-connection send, never a second broadcast.
    expect(peerHost.broadcasts.length).toBe(broadcastCountBeforeSecondConnect);

    view.unmount();
  });

  it("replays the run of frames it has seen for a topic, oldest first, to a station that subscribes it", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("vessel.flight"));
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.flight")).toBe(true),
    );
    act(() => {
      for (const validAt of [1, 2, 3]) {
        transport.emit("vessel.flight", { altitude: validAt }, { validAt });
      }
    });

    const replay = peerHost.cachedFrames("vessel.flight");
    expect(
      replay.map(
        (m) => (m as { message: { meta: Meta } }).message.meta.validAt,
      ),
    ).toEqual([1, 2, 3]);

    view.unmount();
  });

  it("replays only a short tail but answers a station's history request from the main screen's own run", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("vessel.flight"));
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.flight")).toBe(true),
    );
    act(() => {
      for (let validAt = 1; validAt <= 400; validAt++) {
        transport.emit("vessel.flight", { altitude: validAt }, { validAt });
      }
    });

    expect(peerHost.cachedFrames("vessel.flight").length).toBeLessThanOrEqual(
      100,
    );
    const older = peerHost.history("vessel.flight", 1, 200);
    expect(older.map((frame) => frame.meta.validAt)).toEqual(
      Array.from({ length: 200 }, (_, index) => index + 1),
    );
    expect(older[0].payload).toMatchObject({ altitude: 1 });

    view.unmount();
  });

  it("answers a station's history request with every craft's readings, for when the active craft changes", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => {
      peerHost.claim("vessel.flight");
      peerHost.claim("ksp.activeVessel");
    });
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.flight")).toBe(true),
    );
    act(() => {
      for (const [vesselId, validAt] of [
        ["a", 1],
        ["b", 10],
      ] as const) {
        transport.emit(
          "ksp.activeVessel",
          { vesselId, name: vesselId },
          { validAt },
        );
        transport.emit(
          "vessel.flight",
          { altitudeAsl: validAt, meta: { source: `vessel:${vesselId}` } },
          { validAt },
        );
      }
    });

    expect(
      peerHost.history("vessel.flight", 0, 20).map((f) => f.meta.validAt),
    ).toEqual([1, 10]);

    view.unmount();
  });

  it("keeps nothing in a topic's replay run from before a quickload", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("vessel.flight"));
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.flight")).toBe(true),
    );
    act(() => {
      for (const validAt of [1, 2, 3]) {
        transport.emit(
          "vessel.flight",
          { altitude: validAt },
          { validAt, timelineEpoch: 1 },
        );
      }
      transport.emit(
        "vessel.flight",
        { altitude: 99 },
        { validAt: 0.5, timelineEpoch: 2 },
      );
    });

    const replay = peerHost.cachedFrames("vessel.flight");
    expect(
      replay.map(
        (m) => (m as { message: { meta: Meta } }).message.meta.timelineEpoch,
      ),
    ).toEqual([2]);

    view.unmount();
  });

  it("replays nothing from before a quickload for a topic that has sent nothing since", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("vessel.flight"));
    act(() => peerHost.claim("vessel.identity"));
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.identity")).toBe(true),
    );
    act(() => {
      transport.emit(
        "vessel.flight",
        { altitude: 5 },
        { validAt: 1, timelineEpoch: 1 },
      );
      transport.emit(
        "vessel.identity",
        { vesselName: "Old" },
        { validAt: 2, timelineEpoch: 2 },
      );
    });

    expect(peerHost.cachedFrames("vessel.flight")).toEqual([]);
    expect(peerHost.cachedFrames("vessel.identity")).toHaveLength(1);

    view.unmount();
  });

  it("drops vessel.landing's terrain from frames older than the one on the main screen, and keeps every other field", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("vessel.landing"));
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.landing")).toBe(true),
    );
    act(() => {
      for (const validAt of [1, 2, 3]) {
        transport.emit(
          "vessel.landing",
          {
            predictedLatitude: validAt,
            siteHeights: [validAt],
            horizonAngles: [validAt],
            groundTrackDistances: [validAt],
            groundTrackElevations: [validAt],
          },
          { validAt, deliveredAt: validAt },
        );
      }
    });

    /*
     * The relay sees each frame before the main screen's store takes it, so
     * the edge it reads stands on the frame before the newest and the run
     * keeps terrain on the newest two.
     */
    const replay = peerHost
      .cachedFrames("vessel.landing")
      .map(
        (m) =>
          (m as { message: { payload: Record<string, unknown> } }).message
            .payload,
      );
    expect(replay.map((payload) => "siteHeights" in payload)).toEqual([
      false,
      true,
      true,
    ]);
    expect(
      replay.map((payload) =>
        Object.keys(payload).filter((key) => key !== "predictedLatitude"),
      )[0],
    ).toEqual([]);
    expect(replay.every((payload) => "predictedLatitude" in payload)).toBe(
      true,
    );

    view.unmount();
  });

  it("answers a station asking for a topic the host is already holding, from the cache", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    /*
     * The host reads this on its own account, and the only frame arrives
     * before any station exists. `client.subscribe` for an already-held topic
     * sends no wire subscribe and re-emits no frame, so the cache is the only
     * answer.
     */
    expect(transport.isSubscribed("vessel.identity")).toBe(true);
    act(() => {
      transport.emitRaw({
        type: "stream-data",
        topic: "vessel.identity",
        payload: { name: "Kerbal X" },
        meta: makeMeta(),
      });
    });

    act(() => peerHost.connectPeer("station-a"));
    await waitFor(() =>
      expect(peerHost.cachedFrames("vessel.identity")).toMatchObject([
        {
          type: "sitrep-frame",
          message: { topic: "vessel.identity", payload: { name: "Kerbal X" } },
        },
      ]),
    );

    view.unmount();
  });

  it("answers a station subscribing a body's map after the host, and sends no map to a station that only connects", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("bodies.texture.Mun"));
    await waitFor(() =>
      expect(transport.isSubscribed("bodies.texture.Mun")).toBe(true),
    );
    const map = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    act(() =>
      transport.emitRaw({
        type: "stream-binary",
        topic: "bodies.texture.Mun",
        segments: [map],
        meta: makeMeta(),
      }),
    );

    act(() => peerHost.connectPeer("station-b"));
    await waitFor(() =>
      expect(peerHost.getConnectedPeerIds()).toContain("station-b"),
    );
    expect(
      peerHost.sentToPeer.some(
        (e) =>
          e.peerId === "station-b" &&
          e.msg.type === "sitrep-frame" &&
          e.msg.message.type === "stream-binary",
      ),
    ).toBe(false);

    expect(peerHost.cachedFrames("bodies.texture.Mun")).toMatchObject([
      {
        type: "sitrep-frame",
        message: {
          type: "stream-binary",
          topic: "bodies.texture.Mun",
          segments: [map],
        },
      },
    ]);

    view.unmount();
  });

  it("answers a station subscribing a body's map after a quickload, from the map sent before it", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("bodies.texture.Kerbin"));
    act(() => peerHost.claim("vessel.flight"));
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.flight")).toBe(true),
    );
    const map = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    act(() => {
      transport.emitRaw({
        type: "stream-binary",
        topic: "bodies.texture.Kerbin",
        segments: [map],
        meta: makeMeta({ timelineEpoch: 1 }),
      });
      transport.emit(
        "vessel.flight",
        { altitude: 5 },
        { validAt: 2, timelineEpoch: 2 },
      );
    });

    expect(peerHost.cachedFrames("bodies.texture.Kerbin")).toMatchObject([
      {
        type: "sitrep-frame",
        message: { type: "stream-binary", segments: [map] },
      },
    ]);

    view.unmount();
  });

  it("answers a station subscribing a body's biome map after a quickload, from the map sent before it", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("bodies.biomes.Kerbin"));
    act(() => peerHost.claim("vessel.flight"));
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.flight")).toBe(true),
    );
    const header = new Uint8Array([0x7b, 0x7d]);
    act(() => {
      transport.emitRaw({
        type: "stream-binary",
        topic: "bodies.biomes.Kerbin",
        segments: [header],
        meta: makeMeta({ timelineEpoch: 1 }),
      });
      transport.emit(
        "vessel.flight",
        { altitude: 5 },
        { validAt: 2, timelineEpoch: 2 },
      );
    });

    expect(peerHost.cachedFrames("bodies.biomes.Kerbin")).toMatchObject([
      {
        type: "sitrep-frame",
        message: { type: "stream-binary", segments: [header] },
      },
    ]);

    view.unmount();
  });

  it("sends a body's map as it arrives to the stations reading that body, and to no other", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);
    const maps = () =>
      peerHost.broadcasts.filter(
        (m) => m.type === "sitrep-frame" && m.message.type === "stream-binary",
      );

    act(() => peerHost.connectPeer("station-a"));
    await waitFor(() =>
      expect(transport.isSubscribed("system.uplinks")).toBe(true),
    );
    act(() =>
      transport.emitRaw({
        type: "stream-binary",
        topic: "bodies.texture.Mun",
        segments: [new Uint8Array([1])],
        meta: makeMeta(),
      }),
    );
    expect(maps()).toHaveLength(0);

    act(() => peerHost.claim("bodies.texture.Kerbin"));
    act(() =>
      transport.emitRaw({
        type: "stream-binary",
        topic: "bodies.texture.Kerbin",
        segments: [new Uint8Array([2])],
        meta: makeMeta(),
      }),
    );
    expect(maps()).toMatchObject([
      { message: { topic: "bodies.texture.Kerbin" } },
    ]);

    view.unmount();
  });

  it("replays the newest megabyte of a Topic whose frames are large, and always its newest frame", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("vessel.parts"));
    act(() => peerHost.claim("terrain.grid.Kerbin"));
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.parts")).toBe(true),
    );
    act(() => {
      for (let validAt = 1; validAt <= 47; validAt++) {
        transport.emit(
          "vessel.parts",
          { parts: "p".repeat(96_000) },
          { validAt },
        );
      }
      for (let validAt = 1; validAt <= 3; validAt++) {
        transport.emit(
          "terrain.grid.Kerbin",
          { grid: "g".repeat(2 * REPLAY_RUN_BYTES) },
          { validAt },
        );
      }
    });
    const validAts = (topic: string) =>
      peerHost
        .cachedFrames(topic)
        .map((m) => (m as { message: { meta: Meta } }).message.meta.validAt);

    const parts = validAts("vessel.parts");
    expect(parts.at(-1)).toBe(47);
    expect(parts).toHaveLength(11);
    expect(validAts("terrain.grid.Kerbin")).toEqual([3]);

    view.unmount();
  });

  it("never replays a radio transmission to a station subscribing late", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("commcast.radio"));
    await waitFor(() =>
      expect(transport.isSubscribed("commcast.radio")).toBe(true),
    );
    act(() =>
      transport.emitRaw({
        type: "stream-binary",
        topic: "commcast.radio",
        segments: [new Uint8Array([1, 2, 3])],
        meta: makeMeta(),
      }),
    );

    expect(peerHost.cachedFrames("commcast.radio")).toEqual([]);

    view.unmount();
  });

  it("relays event frames live but never backfills them to a later-connecting station", async () => {
    const peerHost = makeFakeHost();
    const { transport, view } = renderRelay(peerHost);

    act(() => peerHost.connectPeer("station-a"));
    act(() => peerHost.claim("crash.lastCrash"));
    await waitFor(() =>
      expect(transport.isSubscribed("crash.lastCrash")).toBe(true),
    );

    const eventFrame: ServerMessage = {
      type: "event",
      topic: "crash.lastCrash",
      name: "crash",
      meta: makeMeta(),
    };
    act(() => transport.emitRaw(eventFrame));

    await waitFor(() =>
      expect(
        peerHost.broadcasts.some(
          (m) => m.type === "sitrep-frame" && m.message.type === "event",
        ),
      ).toBe(true),
    );

    act(() => peerHost.connectPeer("station-b"));
    // Let the connect-driven backfill effect run; there is nothing async to await beyond a microtask/render flush since sendToPeer is synchronous.
    await waitFor(() =>
      expect(peerHost.getConnectedPeerIds()).toContain("station-b"),
    );

    const backfillToB = peerHost.sentToPeer.filter(
      (e) => e.peerId === "station-b" && e.msg.type !== "sitrep-link",
    );
    expect(
      backfillToB.every(
        (e) => e.msg.type === "sitrep-frame" && e.msg.message.type !== "event",
      ),
    ).toBe(true);

    view.unmount();
  });

  describe("the game's own state", () => {
    const loading: ServerMessage = {
      type: "game-state",
      bootId: "run-a",
      timelineEpoch: 0,
      state: "loading",
      scene: "FLIGHT",
    };

    it("goes to every connected station, whatever vantage it reads from", async () => {
      const peerHost = makeFakeHost();
      const { transport, view } = renderRelay(peerHost);
      act(() => peerHost.connectPeer("station-a"));

      act(() => transport.emitRaw(loading));

      expect(peerHost.allBroadcasts).toContainEqual({
        type: "sitrep-frame",
        message: loading,
      });
      view.unmount();
    });

    it("is told to a station that connects after it, from the cache and to that station alone", async () => {
      const peerHost = makeFakeHost();
      const { transport, view } = renderRelay(peerHost);
      act(() => transport.emitRaw(loading));

      act(() => peerHost.connectPeer("station-late"));

      expect(peerHost.sentToPeer).toContainEqual({
        peerId: "station-late",
        msg: { type: "sitrep-frame", message: loading },
      });
      view.unmount();
    });

    it("tells a late station the latest state and not the one before it", async () => {
      const peerHost = makeFakeHost();
      const { transport, view } = renderRelay(peerHost);
      const ready: ServerMessage = {
        type: "game-state",
        bootId: "run-a",
        timelineEpoch: 0,
        state: "ready",
        scene: "FLIGHT",
      };
      act(() => transport.emitRaw(loading));
      act(() => transport.emitRaw(ready));

      act(() => peerHost.connectPeer("station-late"));

      const told = peerHost.sentToPeer
        .map((sent) => sent.msg)
        .filter(
          (msg) =>
            msg.type === "sitrep-frame" && msg.message.type === "game-state",
        );
      expect(told).toEqual([{ type: "sitrep-frame", message: ready }]);
      view.unmount();
    });

    it("is not held over into a rebuilt client, whose game is a new process", async () => {
      const peerHost = makeFakeHost();
      const first = renderRelay(peerHost);
      act(() => first.transport.emitRaw(loading));
      const sentBefore = peerHost.sentToPeer.length;

      const transport = new StubTransport();
      first.view.rerender(
        <TelemetryProvider client={new TelemetryClient(transport)}>
          <SitrepPeerRelay peerHost={asHostService(peerHost)} />
        </TelemetryProvider>,
      );
      act(() => peerHost.connectPeer("station-late"));

      expect(
        peerHost.sentToPeer
          .slice(sentBefore)
          .some(
            (sent) =>
              sent.msg.type === "sitrep-frame" &&
              sent.msg.message.type === "game-state",
          ),
      ).toBe(false);
      first.view.unmount();
    });
  });
});

describe("SitrepPeerRelay tells stations whether the stream to the mod is open", () => {
  it("tells a connecting station, and every station on each change", async () => {
    const peerHost = makeFakeHost();
    let store: TimelineStore | undefined;
    function Grab() {
      store = useTelemetryStore();
      return null;
    }
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const view = render(
      <TelemetryProvider client={client}>
        <Grab />
        <SitrepPeerRelay peerHost={asHostService(peerHost)} />
      </TelemetryProvider>,
    );
    const links = () =>
      [...peerHost.broadcasts, ...peerHost.sentToPeer.map((e) => e.msg)].filter(
        (m) => m.type === "sitrep-link",
      );

    act(() => peerHost.connectPeer("station-a"));
    expect(peerHost.sentToPeer).toContainEqual({
      peerId: "station-a",
      msg: { type: "sitrep-link", connected: true },
    });

    const before = links().length;
    act(() => store?.setTransportConnected(false));
    act(() => store?.setTransportConnected(true));
    expect(peerHost.broadcasts.filter((m) => m.type === "sitrep-link")).toEqual(
      [
        { type: "sitrep-link", connected: false },
        { type: "sitrep-link", connected: true },
      ],
    );
    expect(links().length).toBe(before + 2);
    view.unmount();
  });

  it("tells stations the link is open again when a rebuilt client replaces one that lost it", async () => {
    const peerHost = makeFakeHost();
    let store: TimelineStore | undefined;
    function Grab() {
      store = useTelemetryStore();
      return null;
    }
    const tree = (client: TelemetryClient) => (
      <TelemetryProvider client={client}>
        <Grab />
        <SitrepPeerRelay peerHost={asHostService(peerHost)} />
      </TelemetryProvider>
    );
    const view = render(tree(new TelemetryClient(new StubTransport())));
    act(() => peerHost.connectPeer("station-a"));
    act(() => store?.setTransportConnected(false));
    expect(peerHost.broadcasts.at(-1)).toEqual({
      type: "sitrep-link",
      connected: false,
    });

    view.rerender(tree(new TelemetryClient(new StubTransport())));

    const links = peerHost.broadcasts.filter((m) => m.type === "sitrep-link");
    expect(links.at(-1)).toEqual({ type: "sitrep-link", connected: true });
    view.unmount();
  });
});
