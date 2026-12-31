import { TelemetryClient, TelemetryProvider } from "@ksp-gonogo/sitrep-client";
import { Quality, Staleness } from "@ksp-gonogo/sitrep-sdk";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import type {
  PeerHostService,
  SitrepSubscriptionSink,
} from "../peer/PeerHostService";
import type { PeerMessage } from "../peer/protocol";
import { asHostService } from "../test/peerFakes";
import { SitrepPeerRelay } from "./SitrepPeerRelay";

/** A main screen whose client has read before the relay is mounted, as when the dashboard comes up after the game has answered. */
function mainScreen() {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  let sink: SitrepSubscriptionSink | undefined;
  const connectListeners = new Set<(id: string) => void>();
  const sentToPeer: PeerMessage[] = [];
  const host: Partial<PeerHostService> = {
    getConnectedPeerIds: () => [],
    onPeerConnect: (cb) => {
      connectListeners.add(cb as (id: string) => void);
      return () => connectListeners.delete(cb as (id: string) => void);
    },
    onPeerDisconnect: () => () => {},
    broadcast: () => {},
    sendToPeer: (_id, msg) => {
      sentToPeer.push(msg);
    },
    attachSitrepSink: (next) => {
      sink = next;
      return () => {};
    },
  };
  const ui = (relay: boolean) => (
    <TelemetryProvider client={client}>
      {relay ? <SitrepPeerRelay peerHost={asHostService(host)} /> : null}
    </TelemetryProvider>
  );
  const view = render(ui(false));
  return {
    transport,
    client,
    sentToPeer,
    mountRelay: () => view.rerender(ui(true)),
    connect: () => {
      for (const cb of connectListeners) cb("station-a");
    },
    /** Everything a station's subscribe is answered with, whatever kind of message. */
    stationIsSent: (topic: string) => {
      sink?.subscribe(topic);
      return (sink?.cachedFrames(topic) ?? []).flatMap((m) =>
        m.type === "sitrep-frame" ? [m.message] : [],
      );
    },
    /** What the host does for a station's subscribe: hold the Topic, then hand over what is kept. */
    stationReads: (topic: string) => {
      sink?.subscribe(topic);
      return (sink?.cachedFrames(topic) ?? []).flatMap((m) =>
        m.type === "sitrep-frame" && m.message.type === "stream-data"
          ? [m.message]
          : [],
      );
    },
  };
}

const meta = {
  source: "vessel:a",
  validAt: 100,
  deliveredAt: 104,
  vantage: "ground:home",
  quality: Quality.OnRails,
  staleness: Staleness.Recorded,
  timelineEpoch: 1,
};

describe("a Topic that arrived before the relay was listening", () => {
  it("reaches a station as it arrived, without asking the mod again", () => {
    const main = mainScreen();
    main.client.subscribe("thirdparty.once", () => {});
    act(() => main.transport.emit("thirdparty.once", { figure: 7 }, meta));
    const asked = main.transport.isSubscribed("thirdparty.once");
    main.mountRelay();

    const frames = main.stationReads("thirdparty.once");

    expect(asked).toBe(true);
    expect(frames).toHaveLength(1);
    expect(frames[0].payload).toEqual({ figure: 7 });
    expect(frames[0].meta).toMatchObject(meta);
  });

  it("sends a joining station the delay the main screen already holds", () => {
    const main = mainScreen();
    act(() => main.transport.emit("comms.delay", { oneWaySeconds: 3 }, meta));
    main.mountRelay();

    act(() => main.connect());

    expect(
      main.sentToPeer.some(
        (m) =>
          m.type === "sitrep-frame" &&
          m.message.type === "stream-data" &&
          m.message.topic === "comms.delay",
      ),
    ).toBe(true);
  });

  it("is withheld once the screen reads from another command centre", () => {
    const main = mainScreen();
    main.client.subscribe("thirdparty.once", () => {});
    main.client.subscribe("thirdparty.later", () => {});
    act(() => main.transport.emit("thirdparty.once", { figure: 7 }, meta));
    act(() =>
      main.transport.emit(
        "thirdparty.later",
        { figure: 8 },
        { ...meta, vantage: "ground:elsewhere", deliveredAt: 110 },
      ),
    );
    main.mountRelay();

    expect(main.stationReads("thirdparty.once")).toEqual([]);
  });

  it("tells a station how often the Topic is restated, as it told the main screen", () => {
    const main = mainScreen();
    main.client.subscribe("thirdparty.quiet", () => {});
    act(() =>
      main.transport.emitRaw({
        type: "event",
        topic: "thirdparty.quiet",
        name: "subscribed",
        keyframeIntervalUt: 600,
        meta: { ...meta, seq: 1, active: true },
      }),
    );
    main.mountRelay();

    expect(main.stationIsSent("thirdparty.quiet")).toContainEqual(
      expect.objectContaining({
        type: "event",
        name: "subscribed",
        keyframeIntervalUt: 600,
      }),
    );
  });

  it("hands a station a body's map the main screen already holds", () => {
    const main = mainScreen();
    const topic = "bodies.texture.Kerbin";
    main.client.subscribe(topic, () => {});
    act(() =>
      main.transport.emitRaw({
        type: "stream-binary",
        topic,
        segments: [new Uint8Array([137, 80, 78, 71])],
        meta: { ...meta, seq: 1, active: true },
      }),
    );
    main.mountRelay();

    expect(main.stationIsSent(topic)).toContainEqual(
      expect.objectContaining({
        type: "stream-binary",
        topic,
        segments: [new Uint8Array([137, 80, 78, 71])],
      }),
    );
  });
});
