import {
  clearPredictionModels,
  fieldReckoning,
  Quality,
  registerPredictionModel,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  type LiveRun,
  onLiveRunRead,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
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
  clearPredictionModels();
  clearReckoners();
  registerCoreReckoners();
  setLiveRun(undefined);
});

/** A prediction model that answers each lab's stored science from a store named for the lab's part. */
function publishLabScience() {
  registerPredictionModel({
    id: "test.lab",
    deps: [],
    build: () => null,
    publishes: [
      {
        topic: "science.lab",
        field: "storedScience",
        entryKey: "partId",
        store: (partId) => `science.lab.science.${partId}`,
        unit: "science",
        notKnown: (payload) =>
          Array.isArray(payload) && payload.length > 0
            ? "no lab is drained"
            : "no lab is read",
      },
    ],
  });
}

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

  it("tells the run's controller it is read, with a run standing and with none", () => {
    let reads = 0;
    const stop = onLiveRunRead(() => {
      reads += 1;
    });
    read("vessel.flight");
    expect(reads).toBeGreaterThan(0);
    const before = reads;
    setLiveRun(run());
    wall = DELAY;
    read("vessel.flight");
    expect(reads).toBeGreaterThan(before);
    stop();
  });

  it("reads nothing of the run while no reading is taken", () => {
    let reads = 0;
    const stop = onLiveRunRead(() => {
      reads += 1;
    });
    const s = store();
    s.ingest("vessel.flight", point(0, flight));
    s.beginFrame();
    setLiveRun(run());
    s.beginFrame();
    expect(reads).toBe(0);
    stop();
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

  describe("past the landing a run ends at", () => {
    const landing = (ut: number): LiveRun["outcome"] => ({
      kind: "impact",
      ut,
      latitude: 0,
      longitude: 0,
      speed: 237,
    });

    it("holds the run's last state, still as the run's and not as read", () => {
      setLiveRun(run({ endUt: 20, outcome: landing(20) }));
      const reading = read("vessel.flight");
      const { reckoning } = reading;
      if (reckoning.status !== "available") throw new Error("not available");
      expect(reckoning.basis).toBe("live-run");
      expect(reckoning.beyondReceived).toBe(true);
      expect(reckoning.value.altitudeAsl.magnitude).toBeCloseTo(9_800, 6);
      expect(reckoning.value.orbitalSpeed.magnitude).toBeCloseTo(420, 6);
    });

    it("is not known once the craft is read later than that landing", () => {
      setLiveRun(run({ endUt: 20, outcome: landing(20) }));
      const s = store();
      s.ingest("vessel.flight", point(0, flight));
      s.ingest("vessel.flight", point(21, flight));
      s.beginFrame();
      wall = SHOWN + 30;
      s.beginFrame();
      expect(s.sampleReading("vessel.flight").reckoning).toMatchObject({
        status: "declined",
        declined: { reason: "beyond-horizon" },
      });
    });

    it("is not held for a run that ends with the craft on an orbit", () => {
      setLiveRun(
        run({
          endUt: 20,
          outcome: {
            kind: "orbit",
            ut: 20,
            apoapsis: 80_000,
            periapsis: 75_000,
            inclination: 0,
          },
        }),
      );
      expect(read("vessel.flight").reckoning).toMatchObject({
        status: "declined",
        declined: { reason: "beyond-horizon" },
      });
    });

    it("reads the craft at rest where the run goes on to fly that", () => {
      setLiveRun(run({ endUt: 1_000, outcome: landing(20) }));
      const { reckoning } = read("vessel.flight");
      if (reckoning.status !== "available") throw new Error("not available");
      expect(reckoning.value.altitudeAsl.magnitude).toBeCloseTo(9_500, 6);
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

describe("vessel.dock, modelled by the live run", () => {
  const vec = (x: number, y: number, z: number) => ({
    x: value("m", x),
    y: value("m", y),
    z: value("m", z),
  });
  const axis = (x: number, y: number, z: number) => ({
    x: value("1", x),
    y: value("1", y),
    z: value("1", z),
  });
  const holding = {
    sas: true,
    sasMode: 0,
    translationX: value("1", 0),
    translationY: value("1", 0),
    translationZ: value("1", 0),
  };
  const dock = {
    relativePosition: vec(1, 2, 30),
    relativeVelocity: {
      x: value("m/s", 0),
      y: value("m/s", 0),
      z: value("m/s", -1),
    },
    distance: value("m", Math.hypot(1, 2, 30)),
    /* The own port faces the scene's third axis, with its right the first and its up the second. */
    ownPortRight: axis(1, 0, 0),
    ownPortUp: axis(0, 1, 0),
    ownPortForward: axis(0, 0, 1),
    targetLoaded: true,
    targetSasOn: true,
    targetSasMode: 0,
    targetTranslating: false,
  };

  function readDock(
    over: Record<string, unknown> = {},
    control: Record<string, unknown> = holding,
  ) {
    const s = store();
    s.ingest("vessel.control", point(0, control));
    s.ingest("vessel.dock", point(0, { ...dock, ...over }));
    s.beginFrame();
    wall = SHOWN;
    s.beginFrame();
    return s.sampleReading<{
      relativePosition: { z: { magnitude: number } };
      relativeVelocity: { z: { magnitude: number } };
      distance: { magnitude: number };
      forwardDot: { magnitude: number };
    }>("vessel.dock");
  }

  /** The target closes along the scene's third axis at one metre a second and drifts one a second along the first. */
  const closing = (over: Partial<LiveRun> = {}) =>
    run({
      targetAt: (ut) => ({
        id: "t1",
        orbitRelativePosition: [0, 0, 0],
        orbitRelativeVelocity: [0, 0, 0],
        relativePosition: [ut, 0, 30 - ut],
        relativeVelocity: [1, 0, -1],
        sceneStill: true,
      }),
      ...over,
    });

  it("moves the reading by how the run moves the target, in the own port's axes", () => {
    setLiveRun(closing());
    const { reckoning } = readDock();
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.basis).toBe("live-run");
    /* The reading is at 0 and the instant shown is 50, so the target has moved 50 closer along the docking axis. */
    expect(reckoning.value.relativePosition.z.magnitude).toBeCloseTo(30 - 50);
    expect(reckoning.value.distance.magnitude).toBeCloseTo(
      Math.hypot(1 + 50, 2, 30 - 50),
    );
  });

  it("goes on turning the own port at the rate it was read turning, so the figures follow its axes", () => {
    setLiveRun(closing());
    /* A quarter turn about the scene's second axis over the 50 s: 0.3 revolutions a minute, right-handed. */
    const { reckoning } = readDock({
      ownAngularVelocity: {
        x: value("rpm", 0),
        y: value("rpm", 0.3),
        z: value("rpm", 0),
      },
    });
    if (reckoning.status !== "available") throw new Error("not available");
    /* The scene offset is (51, 2, -20). The port's docking axis has swung onto the first scene axis, so the range along it is 51. */
    expect(reckoning.value.relativePosition.z.magnitude).toBeCloseTo(51);
    expect(reckoning.value.distance.magnitude).toBeCloseTo(
      Math.hypot(51, 2, 20),
    );
  });

  const angleBetweenPorts = (over: Record<string, unknown>) => {
    setLiveRun(closing());
    const { reckoning } = readDock({
      targetPortForward: axis(0, 0, -1),
      forwardDot: value("1", -1),
      ...over,
    });
    if (reckoning.status !== "available") throw new Error("not available");
    return reckoning.value.forwardDot.magnitude;
  };

  /* A quarter turn about the scene's second axis over the 50 s the reading is shown at. */
  const quarterTurn = {
    x: value("rpm", 0),
    y: value("rpm", 0.3),
    z: value("rpm", 0),
  };

  it("keeps ports facing head-on facing head-on while neither craft turns", () => {
    expect(angleBetweenPorts({})).toBeCloseTo(-1);
  });

  it("holds both ports' axes when neither turn is stated, as for an unloaded target and a craft on rails", () => {
    expect(
      angleBetweenPorts({
        ownAngularVelocity: null,
        targetAngularVelocity: null,
        targetLoaded: false,
      }),
    ).toBeCloseTo(-1);
  });

  it("follows the target turning away from the own port's axis", () => {
    expect(
      angleBetweenPorts({ targetAngularVelocity: quarterTurn }),
    ).toBeCloseTo(0);
  });

  it("keeps the ports head-on when both craft turn alike", () => {
    expect(
      angleBetweenPorts({
        targetAngularVelocity: quarterTurn,
        ownAngularVelocity: quarterTurn,
      }),
    ).toBeCloseTo(-1);
  });

  it("turns the movement into the port's axes when the port does not face the scene's axes", () => {
    setLiveRun(closing());
    /* The port faces the first scene axis, so the drift along it is now along the docking axis. */
    const { reckoning } = readDock({
      ownPortRight: axis(0, 0, -1),
      ownPortUp: axis(0, 1, 0),
      ownPortForward: axis(1, 0, 0),
    });
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.value.relativePosition.z.magnitude).toBeCloseTo(30 + 50);
  });

  it.each([
    ["the own port's axes were not given", { ownPortForward: null }],
  ])("is not known when %s", (_name, over) => {
    setLiveRun(closing());
    expect(readDock(over).reckoning).toMatchObject({ status: "declined" });
  });

  it.each([
    ["the target is not loaded", { targetLoaded: false }],
    ["the target is not holding with SAS", { targetSasOn: false }],
    ["the target is in another SAS mode", { targetSasMode: 1 }],
    ["the target is being translated", { targetTranslating: true }],
    ["the game did not say if the target is loaded", { targetLoaded: null }],
  ])("carries the target forward as last seen when %s", (_name, over) => {
    setLiveRun(closing());
    const { reckoning } = readDock(over);
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.value.relativePosition.z.magnitude).toBeCloseTo(30 - 50);
  });

  it("carries the figures forward when the craft is not holding its attitude", () => {
    setLiveRun(closing());
    const { reckoning } = readDock({}, { ...holding, sasMode: 1 });
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.value.relativePosition.z.magnitude).toBeCloseTo(30 - 50);
  });

  it("takes the craft's translation input as released, so a translating craft is answered", () => {
    setLiveRun(closing());
    const { reckoning } = readDock(
      {},
      { ...holding, translationZ: value("1", 1) },
    );
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.value.relativePosition.z.magnitude).toBeCloseTo(30 - 50);
  });

  it("answers where the scene axes turn with the body, moving the figure by the run's own placement", () => {
    setLiveRun(
      closing({
        targetAt: (ut) => ({
          id: "t1",
          orbitRelativePosition: [0, 0, 0],
          orbitRelativeVelocity: [0, 0, 0],
          relativePosition: [ut, 0, 30 - ut],
          relativeVelocity: [1, 0, -1],
        }),
      }),
    );
    const { reckoning } = readDock();
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.value.relativePosition.z.magnitude).toBeCloseTo(30 - 50);
  });

  it("is not known when there is no live run", () => {
    expect(readDock().reckoning).toMatchObject({ status: "declined" });
  });
});

describe("a Topic field a prediction model publishes, modelled by the live run", () => {
  beforeEach(publishLabScience);

  const lab = (partId: string) => ({
    partId,
    storedScience: value("science", 3),
    scienceCap: value("science", 500),
    scienceRate: value("science/day", 21_600),
  });

  function readLabs(labs: unknown[]) {
    const s = store();
    s.ingest("science.lab", point(0, labs));
    s.beginFrame();
    wall = SHOWN;
    s.beginFrame();
    return s.sampleReading<{ storedScience: { magnitude: number } }[]>(
      "science.lab",
    );
  }

  const holding = (over: Partial<LiveRun> = {}) =>
    run({
      storeAt: (ut, resource) =>
        resource === "science.lab.science.7" ? 3 + ut : undefined,
      ...over,
    });

  it("serves the science the run holds for each lab it drains, and leaves the others as observed", () => {
    setLiveRun(holding());
    const { reckoning } = readLabs([lab("7"), lab("8")]);
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.basis).toBe("live-run");
    expect(reckoning.modelled.map((m) => m.path).sort()).toEqual([
      "",
      "0.storedScience",
    ]);
    expect(reckoning.value[0].storedScience.magnitude).toBe(3 + 50);
    expect(reckoning.value[1].storedScience.magnitude).toBe(3);
  });

  it("is not known, with the model's own reason, when the run holds none of the stores", () => {
    setLiveRun(holding({ storeAt: () => undefined }));
    expect(readLabs([lab("7")]).reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "model-inapplicable", note: "no lab is drained" },
    });
  });

  it("has no model once no prediction model publishes the Topic", () => {
    clearPredictionModels();
    setLiveRun(holding());
    expect(readLabs([lab("7")]).reckoning).toMatchObject({
      status: "declined",
    });
  });

  it("is not known when there is no live run", () => {
    expect(readLabs([lab("7")]).reckoning).toMatchObject({
      status: "declined",
    });
  });
});

describe("comms.delay, modelled by the live run", () => {
  const observed = {
    oneWaySeconds: value("s", 0.5),
    source: 1,
    meta: { source: "vessel:probe" },
  };

  function readDelay() {
    const s = store();
    s.ingest("comms.delay", point(0, observed));
    s.beginFrame();
    wall = SHOWN;
    s.beginFrame();
    return s.sampleReading<{ oneWaySeconds: { magnitude: number } }>(
      "comms.delay",
    );
  }

  const gaps = ["the route home is the shortest open"];

  it("serves the delay the run states at the instant shown, as a live-run model", () => {
    setLiveRun(
      run({
        delayAt: (ut) => ({
          oneWaySeconds: ut / 100,
          route: ["vessel:probe", "ground:KSC"],
          gaps,
        }),
      }),
    );
    const { reckoning } = readDelay();
    expect(reckoning.status).toBe("available");
    if (reckoning.status !== "available") return;
    expect(reckoning.basis).toBe("live-run");
    expect(reckoning.modelled.map((m) => m.path)).toEqual([
      "",
      "oneWaySeconds",
      "source",
    ]);
    expect(reckoning.gaps).toEqual(gaps);
    expect(reckoning.value.oneWaySeconds.magnitude).toBeCloseTo(0.5, 6);
  });

  it("is not known, with the run's reason, where the run cannot place the route", () => {
    setLiveRun(
      run({ delayAt: () => ({ notKnown: "a relay's orbit is not read" }) }),
    );
    expect(readDelay().reckoning).toMatchObject({
      status: "declined",
      declined: {
        reason: "model-inapplicable",
        note: "a relay's orbit is not read",
      },
    });
  });

  it("states no path, as a null delay, where no link home is open, and not a figure that is not known", () => {
    setLiveRun(run({ delayAt: () => ({ noRoute: true }) }));
    const { reckoning } = readDelay();
    expect(reckoning.status).toBe("available");
    if (reckoning.status !== "available") return;
    expect(reckoning.value.oneWaySeconds).toBeNull();
    expect(reckoning.modelled.map((m) => m.path)).toEqual([
      "",
      "oneWaySeconds",
      "source",
    ]);
  });

  it("is not known when the run states no delay", () => {
    setLiveRun(run());
    expect(readDelay().reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "input-absent", input: "@liveRun" },
    });
  });
});

describe("vessel.orbit.truth, modelled by the live run", () => {
  const truth = (over: Record<string, unknown> = {}) => ({
    position: {
      x: value("m", 1),
      y: value("m", 2),
      z: value("m", 3),
    },
    velocity: {
      x: value("m/s", 4),
      y: value("m/s", 5),
      z: value("m/s", 6),
    },
    frameRotating: false,
    ...over,
  });

  function readTruth(payload: unknown) {
    const s = store();
    s.ingest("vessel.orbit.truth", point(0, payload));
    s.beginFrame();
    wall = SHOWN;
    s.beginFrame();
    return s.sampleReading<{
      position: { x: { magnitude: number } };
      velocity: { z: { magnitude: number } };
    }>("vessel.orbit.truth");
  }

  const placed = (over: Partial<LiveRun> = {}) =>
    run({
      stateAt: (ut) => ({
        ...run().stateAt(ut)!,
        position: [100 + ut, 0, 0],
        velocity: [0, 0, 7],
      }),
      ...over,
    });

  it("serves the place and velocity the run holds at the instant shown", () => {
    setLiveRun(placed());
    const { reckoning } = readTruth(truth());
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.basis).toBe("live-run");
    expect(reckoning.modelled.map((m) => m.path).sort()).toEqual([
      "",
      "position",
      "velocity",
    ]);
    expect(reckoning.value.position.x.magnitude).toBe(150);
    expect(reckoning.value.velocity.z.magnitude).toBe(7);
  });

  it("is not known for vectors in a frame turning with the body", () => {
    setLiveRun(placed());
    expect(readTruth(truth({ frameRotating: true })).reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "model-inapplicable" },
    });
  });

  it("is not known where the run states no place", () => {
    setLiveRun(run());
    expect(readTruth(truth()).reckoning).toMatchObject({
      status: "declined",
      declined: { reason: "input-absent" },
    });
  });

  it("is not known when there is no live run", () => {
    expect(readTruth(truth()).reckoning).toMatchObject({ status: "declined" });
  });
});

describe("a published Topic with no entry read", () => {
  it("gives the model's reason for an empty list", () => {
    publishLabScience();
    setLiveRun(run());
    const s = store();
    s.ingest("science.lab", point(0, []));
    s.beginFrame();
    wall = SHOWN;
    s.beginFrame();
    expect(s.sampleReading("science.lab").reckoning).toMatchObject({
      status: "declined",
      declined: { note: "no lab is read" },
    });
  });
});

describe("the figures the live run computes beside the craft's path", () => {
  function reading<Payload>(topic: string, payload: unknown) {
    wall = DELAY;
    const s = store();
    s.ingest(topic, point(0, payload));
    s.beginFrame();
    wall = SHOWN;
    s.beginFrame();
    return s.sampleReading<Payload>(topic);
  }

  const figured = () =>
    run({
      figuresAt: (ut) => ({
        latitude: 1,
        verticalSpeed: 0 - ut,
        mach: 2,
        totalMass: 20 - ut / 10,
        currentThrust: 0,
        totalDvVac: 900,
        stageCount: 1,
        resources: {
          LiquidFuel: { current: 100 - ut, max: 100 },
          Ore: { current: 5, max: 5 },
        },
        dvStages: [{ stage: 0, dvVac: 900 - ut, startMass: 20 }],
      }),
    });

  it("serves vessel.flight's speed, place and air figures from the run", () => {
    setLiveRun(figured());
    const { reckoning } = reading<
      Record<string, { magnitude: number } | undefined>
    >("vessel.flight", {
      ...flight,
      verticalSpeed: value("m/s", 0),
      mach: value("1", 0),
    });
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.modelled.map((m) => m.path)).toEqual(
      expect.arrayContaining(["latitude", "verticalSpeed", "mach"]),
    );
    expect(reckoning.value.verticalSpeed?.magnitude).toBe(-50);
    expect(reckoning.value.mach?.magnitude).toBe(2);
  });

  it("serves vessel.propulsion's mass and thrust from the run, over the reading for the rest", () => {
    setLiveRun(figured());
    const { reckoning } = reading<
      Record<string, { magnitude: number } | undefined>
    >("vessel.propulsion", {
      totalMass: value("t", 20),
      currentThrust: value("kN", 200),
      specificImpulse: value("s", 300),
    });
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.basis).toBe("live-run");
    expect(reckoning.modelled.map((m) => m.path).sort()).toEqual([
      "",
      "currentThrust",
      "totalMass",
    ]);
    expect(reckoning.value.totalMass?.magnitude).toBe(15);
    expect(reckoning.value.currentThrust?.magnitude).toBe(0);
  });

  it("serves the amount of each resource the run and the reading both hold", () => {
    setLiveRun(figured());
    const { reckoning } = reading<{
      resources: Record<string, { current: { magnitude: number } }>;
    }>("vessel.resources", {
      resources: {
        LiquidFuel: {
          current: value("units", 100),
          max: value("units", 100),
          active: true,
        },
        Xenon: {
          current: value("units", 7),
          max: value("units", 7),
          active: true,
        },
      },
    });
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.modelled.map((m) => m.path).sort()).toEqual([
      "",
      "resources.LiquidFuel.current",
      "resources.LiquidFuel.max",
    ]);
    expect(reckoning.value.resources.LiquidFuel.current.magnitude).toBe(50);
    expect(reckoning.value.resources.Xenon.current.magnitude).toBe(7);
    expect(reckoning.value.resources.Ore).toBeUndefined();
  });

  it("serves dv.stages as the stages the run still has to burn", () => {
    setLiveRun(figured());
    const { reckoning } = reading<
      { stage: number; dvVac: { magnitude: number }; burnTime?: unknown }[]
    >("dv.stages", [
      { stage: 1, dvVac: value("m/s", 400), burnTime: value("s", 30) },
      { stage: 0, dvVac: value("m/s", 900), burnTime: value("s", 60) },
    ]);
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.value.map((entry) => entry.stage)).toEqual([0]);
    expect(reckoning.value[0].dvVac.magnitude).toBe(850);
    expect(reckoning.value[0].burnTime).toBeDefined();
  });

  it("serves dv.summary's totals from the run", () => {
    setLiveRun(figured());
    const { reckoning } = reading<
      Record<string, { magnitude: number } | number | undefined>
    >("dv.summary", {
      stageCount: 2,
      totalDvVac: value("m/s", 1_300),
    });
    if (reckoning.status !== "available") throw new Error("not available");
    expect(reckoning.value.totalDvVac).toMatchObject({ magnitude: 900 });
  });

  it("is not known for each of them where the run holds none of the figures", () => {
    setLiveRun(run());
    for (const [topic, payload] of [
      ["vessel.propulsion", { totalMass: value("t", 20) }],
      [
        "vessel.resources",
        {
          resources: {
            Xenon: {
              current: value("units", 7),
              max: value("units", 7),
              active: true,
            },
          },
        },
      ],
      ["dv.stages", []],
      ["dv.summary", { stageCount: 2 }],
    ] as const)
      expect(reading(topic, payload).reckoning.status, topic).toBe("declined");
  });
});

describe("the store of a mode's samples", () => {
  it("takes no modelled value from the live run, which is flown from the live craft", () => {
    const planned = new TimelineStore(
      new ViewClock({
        nowWall: () => wall,
        warpRate: () => 1,
        delaySeconds: () => DELAY,
      }),
      { mode: { id: "planning", modelled: true } },
    );
    planned.setTransportConnected(false);
    planned.ingest("vessel.flight", point(0, flight));
    setLiveRun(run());
    wall = SHOWN;
    planned.beginFrame();

    const reading = planned.sampleReading(
      "vessel.flight",
      planned.beginFrame(),
    );

    expect(reading).toMatchObject({
      value: { altitudeAsl: value("m", 10_000) },
    });
    expect(reading.reckoning.status).not.toBe("available");
  });
});
