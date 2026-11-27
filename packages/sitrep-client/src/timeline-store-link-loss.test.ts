import { Staleness } from "@ksp-gonogo/sitrep-sdk";
import { describe, expect, it } from "vitest";
import { makeMeta } from "./stub-transport";
import type { TimelinePoint } from "./timeline";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

function point(validAt: number, payload: unknown): TimelinePoint<unknown> {
  return {
    validAt,
    payload,
    meta: makeMeta({ validAt, deliveredAt: validAt }),
    epoch: 0,
  };
}

function store(): TimelineStore {
  return new TimelineStore(
    new ViewClock({ delaySeconds: () => 0, warpRate: () => 1 }),
  );
}

const CREW = { count: 2, capacity: 6, crew: [{ name: "Bob Kerman" }] };
const LOST = { connected: false, controlSource: 0, hasLocalControl: false };
const LINKED = { connected: true, controlSource: 2, hasLocalControl: true };

/**
 * A pod undocks and the craft left with no antenna reads connected false, after which
 * the mod sends it nothing: the last crew and parts frames, at 36909.1, are all the
 * ground has, and the loss itself arrives at 36910.1.
 */
describe("readings of a craft whose link home is lost", () => {
  it("are held from their last value before the blackout", () => {
    const s = store();
    s.ingest("vessel.crew", point(36909.1, CREW));
    s.ingest("vessel.parts", point(36909.1, { parts: [] }));
    s.ingest("comms.link", point(36910.1, LOST));
    s.beginFrame();

    const crew = s.sampleReading("vessel.crew");
    expect(crew.state).toBe("held");
    expect(crew.state === "held" && crew.grade).toBe("last-before-blackout");
    const parts = s.sampleReading("vessel.parts");
    expect(parts.state === "held" && parts.grade).toBe("last-before-blackout");
  });

  it("are current when frames taken after the loss still arrive", () => {
    const s = store();
    s.ingest("comms.link", point(36910.1, LOST));
    s.ingest("vessel.crew", point(36911.2, CREW));
    s.beginFrame();

    expect(s.sampleReading("vessel.crew").state).toBe("observed");
  });

  it("are current while the link stands", () => {
    const s = store();
    s.ingest("vessel.crew", point(36909.1, CREW));
    s.ingest("comms.link", point(36910.1, LINKED));
    s.beginFrame();

    expect(s.sampleReading("vessel.crew").state).toBe("observed");
  });

  it("do not hold what the ground knows without the craft", () => {
    const s = store();
    s.ingest("trackingStation.bodies", point(36909.1, { bodies: [] }));
    s.ingest("comms.link", point(36910.1, LOST));
    s.beginFrame();

    expect(s.sampleReading("trackingStation.bodies").state).toBe("observed");
    expect(s.sampleReading("comms.link").state).toBe("observed");
  });
});

describe("readings of the active craft outside the vessel namespace when its link is lost", () => {
  it("are held from their last value before the blackout", () => {
    const s = store();
    s.ingest("dv.stages", point(36909.1, { stages: [] }));
    s.ingest("crash.lastCrash", point(36909.1, { partName: "pod" }));
    s.ingest("target.available", point(36909.1, { targets: [] }));
    s.ingest("comms.link", point(36910.1, LOST));
    s.beginFrame();

    for (const topic of ["dv.stages", "crash.lastCrash", "target.available"]) {
      const reading = s.sampleReading(topic);
      expect(reading.state).toBe("held");
      expect(reading.state === "held" && reading.grade).toBe(
        "last-before-blackout",
      );
    }
  });

  it("are current when frames taken after the loss still arrive", () => {
    const s = store();
    s.ingest("comms.link", point(36910.1, LOST));
    s.ingest("dv.stages", point(36911.2, { stages: [] }));
    s.beginFrame();

    expect(s.sampleReading("dv.stages").state).toBe("observed");
  });

  it("leave the reports of the link itself and a craft's own namespace alone", () => {
    const s = store();
    s.ingest("comms.connectivity", point(36909.1, LINKED));
    s.ingest("fleet.abc.state", point(36909.1, { name: "Other" }));
    s.ingest("comms.link", point(36910.1, LOST));
    s.beginFrame();

    expect(s.sampleReading("comms.connectivity").state).toBe("observed");
    expect(s.sampleReading("fleet.abc.state").state).toBe("observed");
  });
});

describe("readings of a craft whose link is lost behind a signal delay", () => {
  it("are held as soon as the loss is delivered, without waiting for the heartbeat", () => {
    let wall = 0;
    const s = new TimelineStore(
      new ViewClock({
        delaySeconds: () => 27,
        warpRate: () => 1,
        nowWall: () => wall,
      }),
    );
    for (let t = 3300; t <= 3347; t += 1) {
      s.ingest("vessel.crew", point(t, CREW));
    }
    s.ingest("comms.link", point(3347.6, LOST));
    wall = 3375 - 3300;
    s.beginFrame();

    expect(s.sampleReading("vessel.crew").state).toBe("held");
  });
});

/**
 * A screen that loads during a blackout is sent each Topic's last value marked as
 * the last one out before it. A Topic that sends only on change may then send
 * nothing for a long while after the link returns.
 */
describe("a value marked as the last before a blackout", () => {
  const marked = (validAt: number, staleness: Staleness) => ({
    validAt,
    payload: CREW,
    meta: makeMeta({ validAt, deliveredAt: validAt, staleness }),
    epoch: 0,
  });

  it("keeps its mark while the link is down", () => {
    const s = store();
    s.ingest("vessel.crew", marked(493, Staleness.LastBeforeBlackout));
    s.ingest("comms.link", point(495, LOST));
    s.beginFrame();

    expect(s.sampleStatus("vessel.crew")).toBe("last-before-blackout");
  });

  it("keeps its mark while nothing has said whether the link stands", () => {
    const s = store();
    s.ingest("vessel.crew", marked(493, Staleness.LastBeforeBlackout));
    s.beginFrame();

    expect(s.sampleStatus("vessel.crew")).toBe("last-before-blackout");
  });

  it("loses its mark once the link is reported back at a later game time", () => {
    const s = store();
    s.ingest("vessel.crew", marked(493, Staleness.LastBeforeBlackout));
    s.ingest("comms.link", point(495, LOST));
    s.ingest("comms.link", point(496, LINKED));
    s.beginFrame();

    expect(s.sampleStatus("vessel.crew")).toBe("live");
  });

  it("is judged by the game time of the link report, whatever order the frames arrive in", () => {
    const s = store();
    s.ingest("comms.link", point(480, LINKED));
    s.ingest("comms.link", point(495, LOST));
    s.ingest("vessel.crew", marked(493, Staleness.LastBeforeBlackout));
    s.beginFrame();

    expect(s.sampleStatus("vessel.crew")).toBe("last-before-blackout");
  });

  it("loses a held mark the same way", () => {
    const s = store();
    s.ingest("vessel.crew", marked(495.5, Staleness.Held));
    s.ingest("comms.link", point(496, LINKED));
    s.beginFrame();

    expect(s.sampleStatus("vessel.crew")).toBe("live");
  });

  it("stays recorded after the link is back", () => {
    const s = store();
    s.ingest("vessel.crew", marked(493, Staleness.Recorded));
    s.ingest("comms.link", point(496, LINKED));
    s.beginFrame();

    expect(s.sampleStatus("vessel.crew")).toBe("recorded");
  });
});
