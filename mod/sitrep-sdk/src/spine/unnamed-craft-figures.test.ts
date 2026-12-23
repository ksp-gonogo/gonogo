import { describe, expect, it } from "vitest";
import type { Transport, TransportStatus } from "../api/transport";
import { parseServerMessage } from "../client";
import type { ClientMessage, ServerMessage } from "../envelope";
import { TelemetryClient } from "./client";
import "./core-reckoners";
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
const C = "cccccccc-0000-0000-0000-000000000000";
const T = 5000;

/** Every Topic about the active craft whose payload does not name the craft, each with a payload that says which craft it was read from. */
const PAYLOADS: Record<string, (mark: number) => unknown> = {
  "comms.connectivity": (mark) => ({
    connected: mark === 1,
    controlSource: 0,
    hasLocalControl: false,
  }),
  "comms.control": (mark) => ({ level: mark, reason: null }),
  "dv.summary": (mark) => ({ stageCount: mark }),
  "dv.stages": (mark) => [{ stage: mark }],
  "parts.power": (mark) => ({ totalProductionEc: mark }),
  "isru.converters": (mark) => [{ partId: mark }],
  "isru.drills": (mark) => [{ partId: mark }],
  "science.experiments": (mark) => [{ subjectId: String(mark) }],
  "science.instruments": (mark) => [{ partId: mark }],
  "science.lab": (mark) => [{ partId: mark }],
  "science.sensors": (mark) => [{ partId: mark }],
  "science.experimentBreakdown": (mark) => [{ subjectId: String(mark) }],
  "science.transmissions": (mark) => [{ subjectId: String(mark) }],
  "robotics.available": (mark) => ({ available: mark === 1 }),
  "robotics.servos": (mark) => [{ partId: mark }],
  "vessel.gameWindows": (mark) => ({ windows: [{ id: String(mark) }] }),
  "vessel.inventory": (mark) => ({ stores: [{ partId: mark }] }),
  "vessel.light": (mark) => ({ sunlit: mark === 1 }),
};
const TOPICS = Object.keys(PAYLOADS);

interface Flight {
  /** The craft the game names active at an instant, or null for none. */
  active: (ut: number) => string | null;
  /** The craft the game offers to switch to at an instant. */
  offered?: (ut: number) => string[];
  delay: number;
  epoch?: (step: number) => number;
}

/**
 * The real client fed one tick a second as the mod feeds it: the game's own
 * statements at once, a withdrawal of each figure made the instant before the
 * active craft changes and delivered at once, and each figure one delay after
 * it was made.
 */
function rig({ active, offered, delay }: Flight, topics = TOPICS) {
  let wall = 0;
  const store = new TimelineStore(
    new ViewClock({
      nowWall: () => wall,
      warpRate: () => 1,
      delaySeconds: () => delay,
    }),
  );
  const wire = new Wire();
  const client = new TelemetryClient(wire);
  client.attachStore(store);
  for (const topic of [
    ...topics,
    "ksp.activeVessel",
    "ksp.switchableVessels",
  ]) {
    client.subscribe(topic, () => {});
  }
  let seq = 0;
  let epoch = 1;
  let withdrawnFor: string | null = null;
  const say = (
    topic: string,
    payload: unknown,
    validAt: number,
    deliveredAt: number,
  ) => {
    seq += 1;
    wire.deliver({
      type: "stream-data",
      topic,
      payload,
      meta: {
        source: "system",
        validAt,
        deliveredAt,
        seq,
        vantage: "ground:KSC",
        quality: 0,
        active: true,
        staleness: 0,
        timelineEpoch: epoch,
        sampleId: seq,
      },
    });
  };
  const markOf = (craft: string) => (craft === A ? 1 : craft === B ? 2 : 3);
  const tick = (ut: number) => {
    wall += 1;
    const craft = active(ut);
    if (withdrawnFor !== null && craft !== null && craft !== withdrawnFor) {
      for (const topic of topics) say(topic, null, ut - 1e-6, ut);
    }
    if (craft !== null) withdrawnFor = craft;
    say(
      "ksp.activeVessel",
      craft === null ? null : { vesselId: craft, name: craft },
      ut,
      ut,
    );
    if (offered) {
      say(
        "ksp.switchableVessels",
        {
          entries: offered(ut).map((id) => ({
            vesselId: id,
            name: id,
            vesselType: null,
          })),
        },
        ut,
        ut,
      );
    }
    const made = ut - delay;
    const flown = active(made);
    if (flown !== null) {
      for (const topic of topics) {
        say(topic, PAYLOADS[topic](markOf(flown)), made, ut);
      }
    }
    store.beginFrame();
  };
  return {
    store,
    client,
    tick,
    run: (from: number, to: number) => {
      for (let ut = from; ut <= to; ut += 1) tick(ut);
    },
    reset: (ut: number) => {
      epoch += 1;
      withdrawnFor = null;
      wire.deliver({ type: "game-state", state: "loading", scene: "FLIGHT" });
      for (const topic of [
        ...topics,
        "ksp.activeVessel",
        "ksp.switchableVessels",
      ]) {
        seq += 1;
        wire.deliver({
          type: "event",
          topic,
          name: "timeline-reset",
          meta: {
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
          },
        });
      }
      wire.deliver({ type: "game-state", state: "ready", scene: "FLIGHT" });
    },
    /** What a tile reads: the craft its figure came from, or the state when there is no figure. */
    shown: (topic: string) => {
      const reading = store.sampleReading(topic, store.currentFrame());
      if (reading.state !== "observed" && reading.state !== "held") {
        return reading.state;
      }
      const value = JSON.stringify(reading.value);
      for (const [name, mark] of [
        ["A", 1],
        ["B", 2],
        ["C", 3],
      ] as const) {
        if (value === JSON.stringify(decoded(topic, mark))) return name;
      }
      return value;
    },
  };
}

/** The payload as the client decodes it, so a reading is compared like for like. */
function decoded(topic: string, mark: number): unknown {
  let seen: unknown;
  const wire = new Wire();
  const client = new TelemetryClient(wire);
  client.subscribe(topic, (payload) => {
    seen = payload;
  });
  wire.deliver({
    type: "stream-data",
    topic,
    payload: PAYLOADS[topic](mark),
    meta: { source: "system", validAt: 0, deliveredAt: 0, seq: 1 },
  });
  return seen;
}

describe.each(TOPICS)("%s, which names no craft, after a switch", (topic) => {
  it("reads as nothing until the new craft's own reading arrives", () => {
    const flight = rig({ active: (ut) => (ut < T ? A : B), delay: 60 }, [
      topic,
    ]);
    flight.run(T - 100, T - 1);
    expect(flight.shown(topic)).toBe("A");
    flight.tick(T);
    expect(flight.shown(topic)).toBe("pending");
    flight.run(T + 1, T + 59);
    expect(flight.shown(topic)).toBe("pending");
    flight.tick(T + 60);
    expect(flight.shown(topic)).toBe("B");
  });
});

describe("the figures that name no craft", () => {
  const TOPIC = "dv.summary";

  it("read as nothing again on the switch back, and never show the other craft's", () => {
    const flight = rig({
      active: (ut) => (ut < T || ut >= T + 20 ? A : B),
      offered: (ut) => (ut < T || ut >= T + 20 ? [B] : [A]),
      delay: 60,
    });
    flight.run(T - 100, T - 1);
    const seen = new Set<string>();
    for (let ut = T; ut < T + 80; ut += 1) {
      flight.tick(ut);
      seen.add(flight.shown(TOPIC));
    }
    expect([...seen]).toEqual(["pending"]);
    flight.tick(T + 80);
    expect(flight.shown(TOPIC)).toBe("A");
  });

  it("read as nothing for a field of the figure too", () => {
    const flight = rig({ active: (ut) => (ut < T ? A : B), delay: 60 });
    flight.run(T - 100, T - 1);
    const field = () =>
      flight.store.sampleReading(
        "dv.summary.stageCount",
        flight.store.currentFrame(),
      ).state;
    expect(field()).toBe("observed");
    flight.tick(T);
    expect(field()).toBe("pending");
  });

  it("read as nothing to a calculation that takes the figure as it stands", () => {
    const flight = rig({ active: (ut) => (ut < T ? A : B), delay: 60 });
    flight.run(T - 100, T - 1);
    const raw = () =>
      flight.store.sample("dv.stages", flight.store.currentFrame());
    expect(raw()).toBeDefined();
    flight.tick(T);
    expect(raw()).toBeUndefined();
  });

  it("do not blink on a switch with no signal delay", () => {
    const flight = rig({ active: (ut) => (ut < T ? A : B), delay: 0 });
    flight.run(T - 5, T - 1);
    expect(TOPICS.map(flight.shown)).toEqual(TOPICS.map(() => "A"));
    flight.tick(T);
    expect(TOPICS.map(flight.shown)).toEqual(TOPICS.map(() => "B"));
    flight.tick(T + 1);
    expect(TOPICS.map(flight.shown)).toEqual(TOPICS.map(() => "B"));
  });

  it("keep their history through a switch", () => {
    const flight = rig({ active: (ut) => (ut < T ? A : B), delay: 60 });
    flight.run(T - 100, T - 1);
    const before = flight.store
      .sampleRange(TOPIC, T - 1000, T - 62)
      ?.map((point) => point.validAt);
    flight.tick(T);
    expect(before?.length).toBeGreaterThan(50);
    expect(
      flight.store
        .sampleRange(TOPIC, T - 1000, T - 62)
        ?.map((point) => point.validAt),
    ).toEqual(before);
  });

  it("read as nothing when the craft left is recovered and another is flown", () => {
    const flight = rig({
      active: (ut) => (ut < T ? A : ut < T + 10 ? null : B),
      offered: (ut) => (ut < T ? [B] : ut < T + 10 ? [B] : []),
      delay: 60,
    });
    flight.run(T - 100, T + 9);
    flight.tick(T + 10);
    expect(flight.shown(TOPIC)).toBe("pending");
  });
});

describe("the figures that name no craft stay while the craft is the same one", () => {
  const TOPIC = "dv.summary";
  const never = (flight: ReturnType<typeof rig>, from: number, to: number) => {
    const seen = new Set<string>();
    for (let ut = from; ut <= to; ut += 1) {
      flight.tick(ut);
      seen.add(flight.shown(TOPIC));
    }
    return [...seen];
  };

  it("through a docking or an undocking that keeps the craft's id", () => {
    const flight = rig({
      active: () => A,
      offered: (ut) => (ut < T ? [B] : ut < T + 20 ? [] : [B, C]),
      delay: 60,
    });
    flight.run(T - 100, T - 1);
    expect(never(flight, T, T + 100)).toEqual(["A"]);
  });

  it("through a docking that leaves the craft with the other's id", () => {
    const flight = rig({
      active: (ut) => (ut < T ? A : B),
      offered: (ut) => (ut < T ? [B, C] : [C]),
      delay: 60,
    });
    flight.run(T - 100, T - 1);
    expect(never(flight, T, T + 59)).toEqual(["A"]);
    flight.tick(T + 60);
    expect(flight.shown(TOPIC)).toBe("B");
  });

  it("through an undocking or a stage that gives the part flown on a new id", () => {
    const flight = rig({
      active: (ut) => (ut < T ? A : C),
      offered: (ut) => (ut < T ? [B] : [A, B]),
      delay: 60,
    });
    flight.run(T - 100, T - 1);
    expect(never(flight, T, T + 59)).toEqual(["A"]);
    flight.tick(T + 60);
    expect(flight.shown(TOPIC)).toBe("C");
  });

  it("but not through a switch to a craft the game was offering", () => {
    const flight = rig({
      active: (ut) => (ut < T ? A : B),
      offered: (ut) => (ut < T ? [B, C] : [A, C]),
      delay: 60,
    });
    flight.run(T - 100, T - 1);
    expect(never(flight, T, T + 59)).toEqual(["pending"]);
  });

  it("through a scene change out and back to the same craft", () => {
    const flight = rig({
      active: (ut) => (ut >= T && ut < T + 10 ? null : A),
      delay: 0,
    });
    flight.run(T - 100, T + 9);
    expect(never(flight, T + 10, T + 60)).toEqual(["A"]);
  });

  it("through a revert to before a switch", () => {
    const flight = rig({
      active: (ut) => (ut >= T && ut < T + 20 ? B : A),
      delay: 0,
    });
    flight.run(T - 100, T + 30);
    flight.reset(T - 100);
    flight.run(T - 100, T - 98);
    expect(flight.shown(TOPIC)).toBe("A");
    expect(never(flight, T - 97, T - 1)).toEqual(["A"]);
  });

  it("through a load into another craft", () => {
    const flight = rig({ active: (ut) => (ut < T ? A : B), delay: 0 });
    flight.run(T - 10, T - 1);
    flight.reset(T);
    expect(never(flight, T, T + 30)).toEqual(["B"]);
  });

  it("for a screen that joins after the switch", () => {
    const flight = rig({ active: () => B, delay: 60 });
    expect(never(flight, T, T + 30)).toEqual(["B"]);
  });
});
