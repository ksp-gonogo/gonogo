import { LaunchDirectorComponent } from "@ksp-gonogo/components";
import { DashboardItemContext } from "@ksp-gonogo/core";
import {
  TelemetryClient,
  TelemetryProvider,
  type TimelineStore,
  useStreamEvent,
  useTelemetryStoreOptional,
} from "@ksp-gonogo/sitrep-client";
import type { Meta, ServerMessage } from "@ksp-gonogo/sitrep-sdk";
import {
  createFakeWallClock,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MissionBanner } from "../components/MissionBanner";
import type { SitrepSubscriptionSink } from "../peer/PeerHostService";
import type { PeerMessage } from "../peer/protocol";
import { SitrepPeerRelay } from "../telemetry/SitrepPeerRelay";
import { asHostService } from "../test/peerFakes";
import recorded from "./fixtures/two-crashes-at-home.json";

/*
 * Two craft lost far from home while the game moves on to another each time,
 * as the frames were recorded at home. A 1.2.1 mod sends a blank at each move,
 * stamped after the reports that are still on their way; a later one does not.
 * The screens are fed both, at home and through the relay a station reads from.
 */

const HOME = "ground:Kerbin: KSC";
const FIRST = "29c5bb80-f002-451d-b66e-f3a18e8af43e";
const SECOND = "29546523-59fc-492e-ade4-882de970001a";
const THIRD = "bdb6e56e-347f-4a56-8b79-9d265049a0d0";

interface Frame {
  afterMs: number;
  topic: string;
  payload: unknown;
  meta: Partial<Meta>;
}

const isCrashTopic = (f: Frame) => f.topic.startsWith("crash.");
const withBlanks: Frame[] = recorded;
const withoutBlanks = withBlanks.filter(
  (f) => !(isCrashTopic(f) && f.payload === null),
);
const MODS: [string, Frame[]][] = [
  ["a 1.2.1 mod", withBlanks],
  ["a mod that sends no blank", withoutBlanks],
];

/** One screen over a transport, with the crash events it was handed. */
function openScreen(transport: StubTransport, extra?: React.ReactNode) {
  const wall = createFakeWallClock();
  const client = new TelemetryClient(transport);
  const events: string[] = [];
  let store: TimelineStore | undefined;
  const viewClockOptions = { nowWall: wall.now };

  function Tap() {
    store = useTelemetryStoreOptional();
    useStreamEvent<{ vesselId: string } | null>("crash.lastCrash", (report) => {
      if (report) events.push(report.vesselId);
    });
    return null;
  }

  const view = render(
    <ModalProvider>
      <TelemetryProvider client={client} viewClockOptions={viewClockOptions}>
        {extra ?? (
          <>
            <MissionBanner />
            <DashboardItemContext.Provider value={{ instanceId: "director" }}>
              <LaunchDirectorComponent id="director" w={7} h={18} />
            </DashboardItemContext.Provider>
          </>
        )}
        <Tap />
      </TelemetryProvider>
    </ModalProvider>,
  );
  const draw = () => {
    store?.clock.emitFrame();
    store?.beginFrame();
  };
  return { wall, client, events, draw, view };
}

/** The main screen's relay, handing every frame to `station` as it was sent. */
function relayTo(station: StubTransport, sent: ReadonlyMap<number, Frame>) {
  let sink: SitrepSubscriptionSink | undefined;
  const forward = (msg: PeerMessage) => {
    if (msg.type !== "sitrep-frame") return;
    const message = msg.message as ServerMessage;
    if (message.type !== "stream-data") return;
    const frame = sent.get(message.meta.seq);
    if (frame) station.emit(frame.topic, frame.payload, frame.meta);
  };
  const host = {
    getConnectedPeerIds: () => ["station"],
    onPeerConnect: () => () => {},
    onPeerDisconnect: () => () => {},
    broadcast: forward,
    broadcastToVantage: (_vantage: string, msg: PeerMessage) => forward(msg),
    broadcastToReaders: (_v: string, _topic: string, msg: PeerMessage) =>
      forward(msg),
    sendToPeer: (_peer: string, msg: PeerMessage) => forward(msg),
    attachSitrepSink: (next: SitrepSubscriptionSink) => {
      sink = next;
      return () => {};
    },
  };
  return {
    relay: <SitrepPeerRelay peerHost={asHostService(host)} />,
    claim: (topic: string) => sink?.subscribe(topic),
  };
}

function play(where: "home" | "station", frames: Frame[]) {
  const home = new StubTransport();
  const sent = new Map(frames.map((f) => [f.meta.seq ?? 0, f]));
  const station = where === "station" ? new StubTransport() : undefined;
  const relay = station ? relayTo(station, sent) : undefined;
  const main = openScreen(home, relay?.relay);
  const shown = station ? openScreen(station) : main;
  act(() => {
    for (const topic of new Set(frames.map((f) => f.topic))) {
      relay?.claim(topic);
    }
  });
  let at = 0;
  const after: { topic: string; crash: boolean; banner: string }[] = [];
  for (const f of frames) {
    act(() => {
      for (const s of new Set([main, shown])) {
        s.wall.advanceBy((f.afterMs - at) / 1000);
      }
      vi.advanceTimersByTime(f.afterMs - at);
    });
    at = f.afterMs;
    act(() => {
      home.emit(f.topic, f.payload, f.meta);
      main.draw();
      shown.draw();
    });
    act(() => shown.draw());
    after.push({
      topic: f.topic,
      crash: screen.queryByText(/Crash in progress/) !== null,
      banner: screen.queryByText("destroyed") ? "destroyed" : "flying",
    });
  }
  return { events: shown.events, after };
}

const frame = (
  afterMs: number,
  topic: string,
  payload: unknown,
  ut: number,
  seq: number,
): Frame => ({
  afterMs,
  topic,
  payload,
  meta: { validAt: ut, deliveredAt: ut, vantage: HOME, timelineEpoch: 2, seq },
});

const inFlight = frame(0, "spaceCenter.scene", { scene: "Flight" }, 78122.3, 1);
const firstCraft = frame(
  0,
  "vessel.identity",
  { vesselId: FIRST, name: "Split Probe" },
  78122.3,
  2,
);
const noCraft = frame(17861, "vessel.identity", null, 78139.7399979449, 15942);
const inOrder = (frames: Frame[]) =>
  [...frames].sort((a, b) => a.afterMs - b.afterMs);

describe.each(["home", "station"] as const)("at %s", (where) => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  describe.each(MODS)("from %s", (_mod, frames) => {
    it("gives an event listener both reports, once each", () => {
      expect(play(where, frames).events).toEqual([FIRST, SECOND]);
    });

    it("never marks the craft flown now as crashing, though it bears the name of those lost", () => {
      const { after } = play(
        where,
        inOrder([inFlight, firstCraft, noCraft, ...frames]),
      );
      expect(screen.getAllByText("Split Probe").length).toBeGreaterThan(0);
      expect(after.filter((a) => a.crash)).toEqual([]);
      expect(after.filter((a) => a.banner === "destroyed")).toEqual([]);
    });
  });

  it("names the lost craft as destroyed in the banner when its report arrives and no craft is flown", () => {
    const thirdCraft = (f: Frame) => JSON.stringify(f.payload).includes(THIRD);
    const secondReport = (f: Frame) =>
      isCrashTopic(f) && f.meta.validAt === 78140.95999794516;
    const frames = inOrder([
      inFlight,
      firstCraft,
      noCraft,
      ...withoutBlanks.filter((f) => !thirdCraft(f) && !secondReport(f)),
    ]);
    const { after } = play(where, frames);
    expect(after.at(-1)?.banner).toBe("destroyed");
    expect(after.filter((a) => a.banner === "destroyed").length).toBe(1);
  });
});
