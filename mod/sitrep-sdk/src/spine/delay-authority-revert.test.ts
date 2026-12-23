import { describe, expect, it } from "vitest";
import type { Transport } from "../api/transport";
import type { ServerMessage } from "../envelope";
import { makeMeta } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import { DelayAuthority } from "./delay-authority";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

class WireTransport implements Transport {
  readonly status = "connected" as const;
  private readonly listeners = new Set<(m: ServerMessage) => void>();
  send(): void {}
  onMessage(listener: (m: ServerMessage) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  onStatusChange(): () => void {
    return () => {};
  }
  deliver(message: ServerMessage): void {
    for (const l of this.listeners) l(message);
  }
}

const CRAFT = "vessel:e1752c17-6977-4412-921e-1fec79f0e09f";
const DELAY = 30;
const LAUNCH_UT = 313.5;

function rig() {
  let wall = 0;
  const authority = new DelayAuthority();
  const clock = new ViewClock({
    nowWall: () => wall,
    delaySeconds: authority.delaySeconds,
    delayEpoch: authority.delayEpoch,
  });
  const store = new TimelineStore(clock);
  const transport = new WireTransport();
  const client = new TelemetryClient(transport);
  client.attachStore(store);
  authority.attach(client);
  for (const topic of [
    "comms.delay",
    "vessel.flight",
    "vessel.identity",
    "spaceCenter.scene",
  ]) {
    client.subscribe(topic, () => {});
  }
  let seq = 0;
  const send = (
    topic: string,
    payload: unknown,
    validAt: number,
    deliveredAt: number,
    timelineEpoch: number,
  ) => {
    transport.deliver({
      type: "stream-data",
      topic,
      payload,
      meta: makeMeta({
        validAt,
        deliveredAt,
        seq: seq++,
        vantage: "ground:KSC",
        timelineEpoch,
      }),
    } as ServerMessage);
  };
  return {
    authority,
    clock,
    send,
    tick: () => {
      wall += 1;
    },
  };
}

describe("a revert to the VAB from a flight with a real signal delay", () => {
  it("times the view by no delay once the new timeline has no craft", () => {
    const { clock, send, tick } = rig();

    for (let i = 0; i < 40; i++) {
      const ut = LAUNCH_UT + i;
      send("vessel.identity", { vesselId: CRAFT }, ut, ut, 0);
      send(
        "comms.delay",
        { oneWaySeconds: DELAY, source: 1, meta: { source: CRAFT } },
        ut,
        ut,
        0,
      );
      send("vessel.flight", {}, ut - DELAY, ut, 0);
      clock.viewUt();
      tick();
    }

    // The revert: a new epoch, the game clock stopped at launch time, no craft.
    for (let i = 0; i < 10; i++) {
      send("vessel.identity", null, LAUNCH_UT, LAUNCH_UT, 1);
      send("spaceCenter.scene", { scene: "EDITOR" }, LAUNCH_UT, LAUNCH_UT, 1);
      clock.viewUt();
      tick();
    }

    expect(clock.viewUt()).toBeCloseTo(LAUNCH_UT, 1);
  });
});

describe("a launch of another craft after a revert", () => {
  const FIRST = "e1752c17-6977-4412-921e-1fec79f0e09f";
  const NEXT = "25c36f2f-0d0c-4a60-9c53-5c2a2d0b8b11";
  const NEXT_DELAY = 10;

  it("keeps the delay reported for the next craft when the report arrives before the craft is named", () => {
    const { authority, clock, send, tick } = rig();

    for (let i = 0; i < 40; i++) {
      const ut = LAUNCH_UT + i;
      send("vessel.identity", { vesselId: FIRST }, ut, ut, 0);
      send(
        "comms.delay",
        {
          oneWaySeconds: DELAY,
          source: 1,
          meta: { source: `vessel:${FIRST}` },
        },
        ut,
        ut,
        0,
      );
      clock.viewUt();
      tick();
    }

    // The revert: a new epoch with no craft, then the launch loads under another.
    send("vessel.identity", null, LAUNCH_UT, LAUNCH_UT, 1);
    send("vessel.identity", null, LAUNCH_UT, LAUNCH_UT, 2);
    expect(authority.delaySeconds()).toBe(0);

    send(
      "comms.delay",
      {
        oneWaySeconds: NEXT_DELAY,
        source: 1,
        meta: { source: `vessel:${NEXT}` },
      },
      LAUNCH_UT,
      LAUNCH_UT,
      2,
    );
    send("vessel.identity", { vesselId: NEXT }, LAUNCH_UT, LAUNCH_UT, 2);

    expect(authority.delaySeconds()).toBe(NEXT_DELAY);
  });

  it("forgets the delay of the craft before when the next craft is named first", () => {
    const { authority, send } = rig();

    send("vessel.identity", { vesselId: FIRST }, LAUNCH_UT, LAUNCH_UT, 0);
    send(
      "comms.delay",
      { oneWaySeconds: DELAY, source: 1, meta: { source: `vessel:${FIRST}` } },
      LAUNCH_UT,
      LAUNCH_UT,
      0,
    );
    send(
      "vessel.identity",
      { vesselId: NEXT },
      LAUNCH_UT + 1,
      LAUNCH_UT + 1,
      0,
    );

    expect(authority.delaySeconds()).toBe(Number.POSITIVE_INFINITY);
  });
});
