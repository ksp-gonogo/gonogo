import { describe, expect, it } from "vitest";
import { Staleness } from "../__generated__/contract";
import { heldBySilence, withoutReckoning } from "../reading";
import { makeMeta } from "../testing/stub-transport";
import { value } from "../unit-system/value";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

const LINK = "comms.link";

/** A store fed a delivery a second by the ground's own Topic, whose clock a test moves by hand. */
function game() {
  let ut = 0;
  let wall = 0;
  let warp = 1;
  let epoch = 0;
  let delay = 0;
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => wall,
      warpRate: () => warp,
      delaySeconds: () => delay,
    }),
  );
  const send = (
    topic: string,
    payload: unknown,
    at: { validAt?: number; staleness?: Staleness } = {},
  ) => {
    const validAt = at.validAt ?? ut;
    store.ingest(topic, {
      validAt,
      payload,
      epoch,
      meta: makeMeta({
        validAt,
        deliveredAt: ut,
        staleness: at.staleness ?? Staleness.Fresh,
      }),
    });
  };
  const link = () => store.sampleReading(LINK, store.beginFrame());
  return {
    send,
    link,
    report: (at?: { validAt?: number; staleness?: Staleness }) =>
      send(LINK, { connected: true }, at),
    /** Play on for `seconds` of wall time, the ground reporting each second. */
    play(seconds: number) {
      for (let i = 0; i < seconds; i++) {
        wall += 1;
        ut += warp;
        send("ground.clock", ut);
      }
    },
    /** The game clock moves with nothing delivered on the way. */
    leap(gameSeconds: number, wallSeconds = 0) {
      ut += gameSeconds;
      wall += wallSeconds;
      send("ground.clock", ut);
    },
    setWarp(rate: number, stated = true) {
      warp = rate;
      if (stated) this.stateWarp();
    },
    stateWarp(validAt = ut) {
      send(
        "time.warp",
        { warpRate: value("1", warp), keyframeFloorSec: value("s", 1) },
        { validAt },
      );
    },
    setDelay(seconds: number) {
      delay = seconds;
    },
    newTimeline(at: number) {
      epoch += 1;
      ut = at;
      send("ground.clock", ut);
    },
    now: () => ut,
  };
}

describe("heldBySilence", () => {
  it("is false while reports arrive and before the first", () => {
    const g = game();
    g.play(1);
    expect(heldBySilence(g.link())).toBe(false);
    g.report();
    expect(g.link().state).toBe("observed");
    expect(heldBySilence(g.link())).toBe(false);
  });

  it("is true once reports stop while the game runs on", () => {
    const g = game();
    g.play(1);
    g.report();
    g.play(200);
    expect(g.link()).toMatchObject({ state: "held", grade: "held" });
    expect(heldBySilence(g.link())).toBe(true);
    expect(heldBySilence(withoutReckoning(g.link()))).toBe(true);
  });

  it("reads a delay that grew by minutes as a silence while nothing arrives and as current when reports resume", () => {
    const g = game();
    for (let i = 0; i < 4; i++) {
      g.play(30);
      g.report();
    }
    const sentAt = g.now();
    g.play(300);
    expect(g.link().state).toBe("held");
    expect(heldBySilence(g.link())).toBe(true);

    // The screen learns the longer delay from the first report to have crossed it.
    g.setDelay(300);
    g.report({ validAt: sentAt });
    expect(g.link().state).toBe("observed");
    g.play(30);
    g.report({ validAt: sentAt + 30 });
    expect(g.link().state).toBe("observed");

    g.play(800);
    expect(g.link().state).toBe("held");
    expect(heldBySilence(g.link())).toBe(true);
  });

  it("is false after the clock leaps past the last report, until the craft has reported again and gone quiet", () => {
    const g = game();
    g.play(1);
    g.report();
    g.leap(3600);
    expect(g.link().state).toBe("held");
    expect(heldBySilence(g.link())).toBe(false);
    g.play(60);
    expect(heldBySilence(g.link())).toBe(false);

    g.report();
    expect(g.link().state).toBe("observed");
    g.play(200);
    expect(heldBySilence(g.link())).toBe(true);
  });

  it("turns false when the clock leaps in the middle of a silence", () => {
    const g = game();
    g.play(1);
    g.report();
    g.play(200);
    expect(heldBySilence(g.link())).toBe(true);
    g.leap(3600);
    expect(g.link().state).toBe("held");
    expect(heldBySilence(g.link())).toBe(false);
  });

  it("is false after the page slept for minutes, though the wall clock accounts for them", () => {
    const g = game();
    g.play(1);
    g.report();
    g.leap(300, 300);
    g.play(10);
    expect(g.link().state).toBe("held");
    expect(heldBySilence(g.link())).toBe(false);
  });

  it("stays true through a change of warp, stated before or after the first wide step", () => {
    for (const late of [false, true]) {
      const g = game();
      g.play(1);
      g.report();
      g.play(200);
      g.setWarp(1000, !late);
      const changedAt = g.now();
      g.play(1);
      if (late) g.stateWarp(changedAt);
      g.play(20);
      expect(g.link().state).toBe("held");
      expect(heldBySilence(g.link())).toBe(true);

      g.setWarp(1);
      g.play(5);
      expect(heldBySilence(g.link())).toBe(true);
    }
  });

  it("does not take a leap for warp when the warp was raised after it", () => {
    const g = game();
    g.play(1);
    g.report();
    g.leap(3600);
    g.play(5);
    g.setWarp(1000);
    g.play(20);
    expect(g.link().state).toBe("held");
    expect(heldBySilence(g.link())).toBe(false);
  });

  it("is false on a new timeline until the craft reports on it", () => {
    const g = game();
    g.play(100);
    g.report();
    g.play(200);
    expect(heldBySilence(g.link())).toBe(true);
    g.newTimeline(50);
    expect(heldBySilence(g.link())).toBe(false);
    g.play(200);
    expect(heldBySilence(g.link())).toBe(false);
  });

  it("is false for the craft left behind by a switch", () => {
    const g = game();
    g.send("ksp.activeVessel", { vesselId: "a" });
    g.play(1);
    g.report();
    g.play(200);
    expect(heldBySilence(g.link())).toBe(true);
    g.send("ksp.activeVessel", { vesselId: "b" });
    g.play(5);
    expect(heldBySilence(g.link())).toBe(false);
  });

  it("is false for a report the mod itself stamped", () => {
    const g = game();
    g.play(1);
    g.report({ staleness: Staleness.Held });
    g.play(200);
    expect(g.link().state).toBe("held");
    expect(heldBySilence(g.link())).toBe(false);
  });
});
