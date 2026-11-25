import { fieldReckoning, Quality, value } from "@ksp-gonogo/sitrep-sdk";
import { type LiveRun, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { beforeEach, describe, expect, it } from "vitest";
import { clearReckoners, registerCoreReckoners } from "./reckoners";
import { makeMeta } from "./stub-transport";
import type { TimelinePoint } from "./timeline";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

/** The wall time the screen is at, so the model is asked at this less the delay. */
const SHOWN = 60;

function point<Payload>(validAt: number, payload: Payload) {
  return {
    validAt,
    payload,
    meta: makeMeta({
      validAt,
      deliveredAt: validAt,
      source: "vessel:probe",
      quality: Quality.OnRails,
    }),
    epoch: 0,
  } as TimelinePoint<Payload>;
}

/** Seconds a reading takes to reach the screen. */
const DELAY = 10;

/** The wall clock the stores below run on, which the tests move on after the reading is in. */
let wall = DELAY;

function store() {
  const clock = new ViewClock({
    nowWall: () => wall,
    warpRate: () => 1,
    delaySeconds: () => DELAY,
  });
  const s = new TimelineStore(clock);
  s.setTransportConnected(false);
  return s;
}

const flight = {
  latitude: value("°", 0),
  longitude: value("°", 0),
  altitudeAsl: value("m", 10_000),
  orbitalSpeed: value("m/s", 400),
};

const run = (over: Partial<LiveRun> = {}): LiveRun => ({
  startUt: 0,
  endUt: 1_000,
  endReason: "the craft reaches the ground",
  gaps: [],
  stateAt: (ut) => ({
    altitudeAsl: 10_000 - ut * 10,
    orbitalSpeed: 400 + ut,
    referenceBodyIndex: 1,
    sma: 650_000,
    ecc: 0.1,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0.5,
    mu: 3.5316e12,
  }),
  spreadAt: (ut) => (ut > 60 ? undefined : { altitudeAsl: 12 }),
  ...over,
});

beforeEach(() => {
  wall = DELAY;
  clearReckoners();
  registerCoreReckoners();
  setLiveRun(undefined);
});

function read(topic: "vessel.flight") {
  const s = store();
  s.ingest(topic, point(0, flight));
  s.beginFrame();
  wall = SHOWN;
  s.beginFrame();
  return s.sampleReading<{
    altitudeAsl: ReturnType<typeof value>;
    orbitalSpeed: ReturnType<typeof value>;
  }>(topic);
}

describe("vessel.flight, modelled by the live run", () => {
  it("is not known while no run has been flown, and says so", () => {
    expect(read("vessel.flight").reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "input-absent", input: "@liveRun" },
    });
  });

  it("serves the run's altitude and speed at the instant shown, as a live-run model", () => {
    setLiveRun(run());
    const { reckoning } = read("vessel.flight");
    expect(reckoning.status).toBe("available");
    if (reckoning.status !== "available") return;
    expect(reckoning.basis).toBe("live-run");
    expect(reckoning.modelled.map((m) => m.path)).toEqual([
      "",
      "altitudeAsl",
      "orbitalSpeed",
    ]);
    expect(reckoning.value.altitudeAsl.magnitude).toBeCloseTo(9_500, 6);
    expect(reckoning.value.orbitalSpeed.magnitude).toBeCloseTo(450, 6);
  });

  it("bands a figure only where the run has measured, as a measured spread, and leaves the rest out", () => {
    setLiveRun(run());
    const { reckoning } = read("vessel.flight");
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.bands?.altitudeAsl).toMatchObject({ kind: "measured" });
    expect(reckoning.bands?.altitudeAsl?.hi.magnitude).toBeCloseTo(9_512, 6);
    expect(reckoning.bands?.orbitalSpeed).toBeUndefined();
  });

  it("carries what the run takes for granted, on the reckoning and on a field of it", () => {
    setLiveRun(
      run({ gaps: ["the ground is taken as the height below the craft now"] }),
    );
    const { reckoning } = read("vessel.flight");
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.gaps).toEqual([
      "the ground is taken as the height below the craft now",
    ]);
    expect(fieldReckoning(reckoning, "altitudeAsl")).toMatchObject({
      gaps: ["the ground is taken as the height below the craft now"],
    });
  });

  it("offers no band at a lead nothing has measured", () => {
    setLiveRun(run({ spreadAt: () => undefined }));
    const { reckoning } = read("vessel.flight");
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.bands?.altitudeAsl).toBeUndefined();
  });

  it("says a later run will go further when the run ended for want of the time it was asked for", () => {
    setLiveRun(
      run({ endUt: 20, endsForWantOfTime: true, endReason: "one orbit ahead" }),
    );
    expect(read("vessel.flight").reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "beyond-horizon", resolvesByWaiting: true },
    });
  });

  it("is not known, with the reason, when no run could be flown from the readings", () => {
    setLiveRun(
      run({ notKnown: "a fly-by-wire override is steering the craft" }),
    );
    expect(read("vessel.flight").reckoning).toMatchObject({
      status: "declined",
      declined: {
        reason: "model-inapplicable",
        note: "the live run could not be flown: a fly-by-wire override is steering the craft",
      },
    });
  });

  it("is not known past where the run ends, and gives the run's reason", () => {
    setLiveRun(run({ endUt: 20 }));
    expect(read("vessel.flight").reckoning).toMatchObject({
      status: "declined",
      declined: {
        reason: "beyond-horizon",
        note: "the live run ends here: the craft reaches the ground",
      },
    });
  });

  it("builds the reading again on the next frame when a run lands with the clock standing still", () => {
    const s = store();
    s.ingest("vessel.flight", point(0, flight));
    s.beginFrame();
    s.beginFrame();
    wall = SHOWN;
    s.beginFrame();
    const before = s.sampleReading("vessel.flight");
    setLiveRun(run());
    s.beginFrame();
    const after = s.sampleReading("vessel.flight");
    expect(after).not.toBe(before);
    expect(after.reckoning.status).toBe("available");
  });
});

describe("vessel.target, modelled by the live run", () => {
  const payload = {
    name: "Target",
    kind: 0,
    vesselId: "t1",
    relativePosition: { x: value("m", 1), y: value("m", 2), z: value("m", 3) },
    relativeVelocity: {
      x: value("m/s", 0),
      y: value("m/s", 0),
      z: value("m/s", 0),
    },
    sceneTurn: value("rad", 0),
    sceneTurnsBelow: value("m", 1),
  };

  function readTarget() {
    const s = store();
    s.ingest("vessel.target", point(0, payload));
    s.beginFrame();
    wall = SHOWN;
    s.beginFrame();
    return s.sampleReading<Record<string, { x: { magnitude: number } }>>(
      "vessel.target",
    );
  }

  const placed = (over: Partial<LiveRun> = {}) =>
    run({
      targetAt: (ut) => ({
        id: "t1",
        orbitRelativePosition: [10 + ut, 20, 30],
        orbitRelativeVelocity: [1, 2, 3],
        relativePosition: [100, 200, 300],
        relativeVelocity: [4, 5, 6],
      }),
      ...over,
    });

  it("serves the orbit-frame and scene-axes figures the run placed the target at", () => {
    setLiveRun(placed());
    const { reckoning } = readTarget();
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.basis).toBe("live-run");
    expect(reckoning.modelled.map((m) => m.path).sort()).toEqual(
      [
        "",
        "orbitRelativePosition",
        "orbitRelativeVelocity",
        "relativePosition",
        "relativeVelocity",
      ].sort(),
    );
    expect(reckoning.value.relativePosition.x.magnitude).toBe(100);
    expect(reckoning.value.orbitRelativePosition.x.magnitude).toBe(10 + 50);
  });

  it("claims only the orbit-frame figures where the run cannot state the scene axes", () => {
    setLiveRun(
      placed({
        targetAt: () => ({
          id: "t1",
          orbitRelativePosition: [1, 2, 3],
          orbitRelativeVelocity: [0, 0, 0],
        }),
      }),
    );
    const { reckoning } = readTarget();
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.modelled.map((m) => m.path)).not.toContain(
      "relativePosition",
    );
  });

  it("is not known, with the run's words, when the run could not place the target", () => {
    setLiveRun(
      placed({
        targetNotKnown: "the target's orbit is not read",
        targetAt: undefined,
      }),
    );
    expect(readTarget().reckoning).toMatchObject({
      status: "declined",
      declined: {
        reason: "model-inapplicable",
        note: "the live run could not place the target: the target's orbit is not read",
      },
    });
  });

  it("is not known when the run was flown against another target", () => {
    setLiveRun(
      placed({
        targetAt: () => ({
          id: "other",
          orbitRelativePosition: [1, 2, 3],
          orbitRelativeVelocity: [0, 0, 0],
        }),
      }),
    );
    expect(readTarget().reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "input-absent" },
    });
  });

  it("keeps the orbit-frame figures where only the scene-axes figures end before the run does", () => {
    setLiveRun(
      placed({
        targetAt: () => ({
          id: "t1",
          orbitRelativePosition: [1, 2, 3],
          orbitRelativeVelocity: [0, 0, 0],
        }),
        targetEndReason:
          "the game's scene axes change meaning at 1 m above the body, and how is not stated",
      }),
    );
    const { reckoning } = readTarget();
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.modelled.map((m) => m.path)).toContain(
      "orbitRelativePosition",
    );
    expect(reckoning.modelled.map((m) => m.path)).not.toContain(
      "relativePosition",
    );
  });
});
