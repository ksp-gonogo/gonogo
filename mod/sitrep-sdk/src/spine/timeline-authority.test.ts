import { describe, expect, it } from "vitest";
import type { ServerMessage } from "../envelope";
import { makeMeta, StubTransport } from "../testing";
import { TelemetryClient } from "./client";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

/** One screen fed frame by frame, with a view the given delay behind the game. */
function screen(delaySeconds = 0) {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => 0,
      warpRate: () => 1,
      delaySeconds: () => delaySeconds,
    }),
  );
  client.attachStore(store);
  for (const topic of ["craft", "system.uplinks", "late"]) {
    client.subscribe(topic, () => {});
  }
  let seq = 0;
  return {
    client,
    store,
    frame(
      topic: string,
      payload: unknown,
      ut: number,
      timelineEpoch: number,
      deliveredAt = ut,
    ) {
      seq += 1;
      transport.emit(topic, payload, {
        validAt: ut,
        deliveredAt,
        timelineEpoch,
        seq,
        source: "system",
      });
      store.beginFrame();
      store.clock.viewUt();
    },
    game(state: "loading" | "ready", timelineEpoch: number) {
      const message: ServerMessage = {
        type: "game-state",
        state,
        scene: "EDITOR",
        bootId: "run-a",
        timelineEpoch,
      };
      transport.emitRaw(message);
    },
    reset(timelineEpoch: number, keptThroughUt?: number) {
      for (const topic of ["craft", "system.uplinks", "late"]) {
        transport.emitRaw({
          type: "event",
          topic,
          name: "timeline-reset",
          meta: makeMeta({ timelineEpoch, seq: 0 }),
          keptThroughUt,
        });
      }
    },
    shown(topic = "craft") {
      store.beginFrame();
      return store.sample(topic, store.currentFrame())?.payload;
    },
    ut: () => store.clock.viewUt(),
  };
}

describe("the mod's epoch decides the timeline", () => {
  it("infers nothing while a load runs, however far back a system frame is", () => {
    const s = screen();
    s.frame("craft", "flying", 365, 2);
    s.game("loading", 2);
    s.frame("system.uplinks", "early", 314, 2);
    s.frame("craft", "flying", 365, 2);
    expect(s.store.clock.getEpoch()).toBe(2);
    expect(s.ut()).toBe(365);
  });

  it("takes the reset on a revert to launch, whose old frames came after the first new one", () => {
    const s = screen();
    s.frame("craft", "flying", 365, 2);
    s.game("loading", 2);
    s.frame("system.uplinks", "early", 314, 2);
    s.frame("craft", "flying", 365, 2);
    s.reset(3, 313);
    s.frame("craft", "on the pad", 313, 3);
    s.game("ready", 3);
    expect(s.shown()).toBe("on the pad");
    expect(s.ut()).toBe(313);
  });

  it("lets the mod's next epoch replace a rewind inferred after a load that announced none", () => {
    const s = screen();
    s.frame("craft", "flying", 365, 2);
    s.game("loading", 2);
    s.game("ready", 2);
    s.frame("system.uplinks", "early", 314, 2);
    expect(s.ut()).toBe(314);
    s.frame("craft", "flying", 365, 2);
    s.reset(3, 313);
    s.frame("craft", "in the VAB", 313, 3);
    expect(s.shown()).toBe("in the VAB");
    expect(s.ut()).toBe(313);
    expect(s.store.clock.getEpoch()).toBe(3);
  });

  it("never reaches the mod's next epoch, however many rewinds it infers on one", () => {
    const s = screen();
    for (let load = 0; load < 5; load++) {
      s.frame("craft", "flying", 365, 2);
      s.game("loading", 2);
      s.game("ready", 2);
      s.frame("craft", "back", 300 - load, 2);
      expect(s.ut()).toBe(300 - load);
    }
    s.frame("craft", "loaded", 100, 3);
    expect(s.ut()).toBe(100);
  });

  it("refuses a frame of the abandoned timeline after the reset, on a Topic that has said nothing since", () => {
    const s = screen();
    s.frame("craft", "flying", 365, 2);
    s.game("loading", 2);
    s.reset(3, 313);
    s.frame("late", "abandoned", 365, 2);
    expect(s.client.getValue("late")).toBeUndefined();
    expect(s.shown("late")).toBeUndefined();
  });

  it("takes a frame of the older epoch from before the save, which the new timeline kept", () => {
    const s = screen();
    s.frame("craft", "flying", 365, 2);
    s.game("loading", 2);
    s.reset(3, 313);
    s.frame("late", "kept", 310, 2);
    expect(s.client.getValue("late")).toBe("kept");
  });

  it("follows a quickload to before the craft's newest reading", () => {
    const s = screen();
    s.frame("craft", "before", 100, 0);
    s.frame("craft", "after", 200, 0);
    s.game("loading", 0);
    s.frame("system.uplinks", "early", 100.5, 0);
    s.frame("craft", "after", 200, 0);
    s.reset(1, 100);
    s.frame("craft", "loaded", 100, 1);
    s.game("ready", 1);
    s.frame("craft", "flies on", 101, 1);
    expect(s.shown()).toBe("flies on");
    expect(s.ut()).toBe(101);
  });

  it("drops everything when a load of another save keeps nothing, at an earlier UT or a later one", () => {
    for (const ut of [5, 9000]) {
      const s = screen();
      s.frame("craft", "this save", 365, 0);
      s.frame("late", "this save", 365, 0);
      s.game("loading", 0);
      s.frame("system.uplinks", "early", ut, 0);
      s.frame("craft", "this save", 365, 0);
      s.reset(1);
      s.frame("late", "this save", 365, 0);
      s.frame("craft", "other save", ut, 1);
      s.game("ready", 1);
      expect(s.shown()).toBe("other save");
      expect(s.shown("late")).toBeUndefined();
      expect(s.ut()).toBe(ut);
    }
  });

  it("goes on showing a delayed view what its vantage had heard by the save, until the new timeline reaches it", () => {
    const s = screen(10);
    s.frame("craft", "heard", 290, 2, 300);
    s.frame("craft", "undone", 340, 2, 350);
    s.frame("system.uplinks", "now", 365, 2);
    expect(s.shown()).toBe("undone");
    s.game("loading", 2);
    s.frame("system.uplinks", "early", 301, 2);
    s.reset(3, 300);
    expect(s.shown()).toBe("heard");
    s.frame("craft", "undone", 340, 2, 350);
    expect(s.shown()).toBe("heard");
    s.frame("craft", "heard", 290, 3, 300);
    s.frame("system.uplinks", "now", 300, 3);
    s.game("ready", 3);
    expect(s.shown()).toBe("heard");
    expect(s.ut()).toBe(290);
    s.frame("craft", "new", 300, 3, 310);
    s.frame("system.uplinks", "now", 310, 3);
    expect(s.shown()).toBe("new");
  });

  it("begins no frame of its own for a load's resets, and asks for one each time", () => {
    const { client, store, frame, game, reset, shown } = screen();
    frame("craft", { altitude: 1 }, 100, 1);
    let frames = 0;
    let asked = 0;
    store.subscribeFrame(() => {
      frames += 1;
    });
    client.subscribeStore(() => {
      asked += 1;
    });

    game("loading", 2);
    reset(2);

    // One reset for each of the three Topics: drawing each on its own redraws every reader three times.
    expect(frames).toBe(0);
    expect(asked).toBeGreaterThanOrEqual(3);
    expect(shown()).toBeUndefined();
  });
});
