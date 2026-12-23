import { afterEach, describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import { parseServerMessage } from "../client";
import type { ClientMessage, ServerMessage } from "../envelope";
import type { TimelinePoint } from "../timeline";
import { TelemetryClient } from "./client";
import { registerCoreReckoners } from "./core-reckoners";
import { clearReckoners } from "./reckoners";
import { setSpanFlyer } from "./span-runs";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

class Wire implements Transport {
  status: TransportStatus = "connected";
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  send(_message: ClientMessage) {}
  onMessage(listener: (m: ServerMessage) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange() {
    return () => {};
  }
  deliver(frame: object) {
    for (const l of this.listeners) {
      l(parseServerMessage(JSON.stringify(frame)));
    }
  }
}

const A = "aaaaaaaa-0000-0000-0000-000000000000";
const B = "bbbbbbbb-0000-0000-0000-000000000000";
const LAUNCH = 1000;
const SWITCH_TO_B = 1100;
const SWITCH_BACK = 1200;
const REVERT_AT = 1300;
const TOPICS = [
  "comms.signal",
  "ksp.activeVessel",
  "time.warp",
  "vessel.flight",
];

const meta = (ut: number, seq: number, epoch: number) => ({
  source: "system",
  validAt: ut,
  deliveredAt: ut,
  seq,
  vantage: "ground:KSC",
  quality: 0,
  active: true,
  staleness: 0,
  timelineEpoch: epoch,
  sampleId: seq,
});

/**
 * A launch of craft A with no signal delay, a look at a second craft B and
 * back, then a revert to launch. The revert takes the game's UT back before
 * both switches, with A the active craft as it was at launch.
 */
function fly(looksAtB = true) {
  let wall = 0;
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => wall,
      warpRate: () => 1,
      delaySeconds: () => 0,
    }),
  );
  const wire = new Wire();
  const client = new TelemetryClient(wire);
  client.attachStore(store);
  for (const topic of TOPICS) client.subscribe(topic, () => {});
  let seq = 0;
  const tick = (ut: number, epoch: number, active: string) => {
    wall += 1000;
    wire.deliver({
      type: "stream-data",
      topic: "ksp.activeVessel",
      payload: { vesselId: active, name: active === A ? "A" : "B" },
      meta: meta(ut, ++seq, epoch),
    });
    wire.deliver({
      type: "stream-data",
      topic: "comms.signal",
      payload: { strength: 1 },
      meta: meta(ut, ++seq, epoch),
    });
    wire.deliver({
      type: "stream-data",
      topic: "time.warp",
      payload: {
        warpRate: 100,
        observationQuantumUt: 100,
        sampleIntervalUt: 1,
      },
      meta: meta(ut, ++seq, epoch),
    });
    if ((ut - LAUNCH) % 50 === 0) {
      wire.deliver({
        type: "stream-data",
        topic: "vessel.flight",
        payload: { altitudeAsl: ut, meta: { source: `vessel:${active}` } },
        meta: meta(ut, ++seq, epoch),
      });
    }
    store.beginFrame();
  };
  const signal = () =>
    store.sampleReading<{ strength: number }>(
      "comms.signal",
      store.currentFrame(),
    ).state;

  for (let ut = LAUNCH; ut <= REVERT_AT; ut += 1) {
    const active = looksAtB && ut >= SWITCH_TO_B && ut < SWITCH_BACK ? B : A;
    tick(ut, 1, active);
  }
  const beforeRevert = signal();

  wire.deliver({ type: "game-state", state: "loading", scene: "FLIGHT" });
  for (const topic of TOPICS) {
    wire.deliver({
      type: "event",
      topic,
      name: "timeline-reset",
      meta: meta(LAUNCH, ++seq, 2),
    });
  }
  wire.deliver({ type: "game-state", state: "ready", scene: "FLIGHT" });

  const after: string[] = [];
  for (let ut = LAUNCH; ut <= SWITCH_BACK + 5; ut += 1) {
    tick(ut, 2, A);
    after.push(signal());
  }
  return { beforeRevert, after, store };
}

afterEach(() => {
  setSpanFlyer(undefined);
  clearReckoners();
});

describe("revert to launch after looking at another craft and back", () => {
  it("shows the signal reading at once after a revert when no other craft was looked at", () => {
    expect(fly(false).after[2]).toBe("observed");
  });

  it("shows the signal reading before the revert", () => {
    expect(fly().beforeRevert).toBe("observed");
  });

  it("shows the signal reading again within two seconds of the relaunch", () => {
    const { after } = fly();
    expect(after[2]).toBe("observed");
  });

  it("is still showing it a minute after the relaunch", () => {
    const { after } = fly();
    expect(after[60]).toBe("observed");
  });

  it("has the engine fly a warped span of the relaunch that lies before the abandoned switch", () => {
    registerCoreReckoners();
    setSpanFlyer(async () => undefined);
    const { store } = fly();
    const at = (ut: number) => ({ validAt: ut }) as TimelinePoint<unknown>;
    expect(
      store.gapModel("vessel.flight.altitudeAsl", at(LAUNCH), at(LAUNCH + 50)),
    ).toEqual({ carried: false });
  });
});
