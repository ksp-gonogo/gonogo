import { logger } from "@ksp-gonogo/logger";
import {
  type PredictionInput,
  type PredictionRequest,
  predict,
  stockAero,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import type { TimelinePoint } from "@ksp-gonogo/sitrep-client";
import {
  type CommsEnd,
  clearAeroModels,
  clearCommsModels,
  clearPredictionModels,
  elementsFromState,
  PropagationHorizonKind,
  Quality,
  registerAeroModel,
  registerCommsModel,
  registerPredictionModel,
  SasMode,
  Situation,
  SpeedDisplayMode,
  type TopicId,
  TrajectoryKind,
  value,
  type WireOf,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import {
  labDataStore,
  labScienceStore,
  liveRunForReading,
  liveRunNow,
  setLiveRun,
  spanRunFor,
  stateAtEpoch,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editorWire } from "../planning/editorFixture";
import { flightWire } from "../planning/flightFixture";
import { watchModels } from "../planning/planningRun";
import { inThreadContactSweeper } from "../test/helpers";
import recordedFlights from "./__fixtures__/recorded-flights.json";
import recordedFlight from "./__fixtures__/reentry-blackout.json";
import { heldBodyPlaces } from "./bodyPlaces";
import { type LiveRunContext, startLiveRun } from "./controller";
import { ResidualEnvelope } from "./envelope";
import { type FlyWith, flyFrom, type HeardState } from "./flyFrom";
import { registerLabModel } from "./labModel";
import { kerbolBodies } from "./recording";
import { runFromRelay } from "./relay";
import { type LiveRunFlown, liveRunOf } from "./runOf";

const UT = 50_000;

/** The craft's height and speed in its circular orbit, as vessel.flight carries them. */
const FLIGHT = {
  latitude: 0,
  longitude: 0,
  altitudeAsl: 100_000,
  altitudeAslCentreOfMass: 100_000,
  orbitalSpeed: 2_246,
};
const KERBIN_RADIUS = 600_000;

const bodies = kerbolBodies;

/** The bodies with the star's output, the temperature of space and each body's heat figures the game sent on a recorded flight. */
const heated = () => {
  const game = recordedFlight.topics["trackingStation.bodies"] as {
    bodies: { name: string; thermal: unknown }[];
    solarLuminosity: number;
    spaceTemperature: number;
  };
  const figures = new Map(game.bodies.map((b) => [b.name, b.thermal]));
  const own = kerbolBodies();
  return {
    ...own,
    solarLuminosity: game.solarLuminosity,
    spaceTemperature: game.spaceTemperature,
    bodies: own.bodies.map((b) => ({ ...b, thermal: figures.get(b.name) })),
  };
};

type Listener = (
  p: unknown,
  validAt: number | undefined,
  current: boolean,
) => void;

function hub() {
  const listeners = new Map<string, Set<Listener>>();
  return {
    watch: ((topic: string, cb: Listener) => {
      const set = listeners.get(topic) ?? new Set();
      set.add(cb);
      listeners.set(topic, set);
      return () => set.delete(cb);
    }) as LiveRunContext["watch"],
    say(topic: string, payload: unknown, validAt = UT) {
      for (const cb of listeners.get(topic) ?? []) cb(payload, validAt, true);
    },
  };
}

const control = (over: Record<string, unknown> = {}) => ({
  sas: true,
  sasMode: SasMode.Prograde,
  speedMode: SpeedDisplayMode.Orbit,
  throttle: 0,
  flyByWire: false,
  pitch: 0,
  yaw: 0,
  roll: 0,
  ...over,
});

const pendingEntry = (over: Record<string, unknown>) => ({
  id: "1",
  clientRequestId: "",
  command: "vessel.control.setThrottle",
  label: "",
  topic: "",
  vantage: "",
  craft: "vessel:fixture",
  dispatchedAt: UT - 5,
  oneWaySeconds: 10,
  ...over,
});

/** A craft targeted on a circular orbit of Kerbin of this radius, in phase with the craft at the reading. */
const targetOn = (sma: number) => ({
  name: "Target",
  kind: 0,
  vesselId: "target-1",
  bodyIndex: null,
  orbit: {
    ...craft()["vessel.orbit"],
    sma,
  },
});

let h: ReturnType<typeof hub>;
let predictions: number;
let stop: () => void;

let given: (LiveRunFlown | undefined)[];

/** Whether the run is read somewhere other than this page, which every test but those of the readers themselves has it be. */
let readElsewhere: boolean;
/** Tells the controller a reader has arrived somewhere else. */
let readerArrived: () => void;

/** Whether the worker stands in for the real client's rule that a newer prediction cancels the one in flight. */
let superseding = false;

/** What the controller last asked the worker to fly. */
let lastInput: PredictionInput | undefined;
/** The aero model the controller last handed the worker. */
let lastAero: PredictionRequest["aero"];

/** A stand-in for one prediction worker's client, counting what it is sent. */
function workerOf(): LiveRunContext["client"] {
  const worker = { sent: 0 };
  return {
    predict: (async (request: PredictionRequest) => {
      predictions += 1;
      lastInput = request.input;
      lastAero = request.aero;
      const sent = ++worker.sent;
      if (superseding) await new Promise((r) => setTimeout(r, 20));
      /* The worker's client answers a prediction with nothing once a newer one is sent. */
      if (superseding && sent !== worker.sent) return undefined;
      return predict(request.input, {
        /* The worker loads the module a request names; here the game's own air stands in under that model's id. */
        ...(request.aero
          ? {
              aero: { ...stockAero, id: request.input.craft.aerodynamics },
              aeroData: request.aero.data,
            }
          : {}),
        paths: request.paths,
        batches: request.batches,
        maxTime: request.maxTime,
      });
    }) as LiveRunContext["client"]["predict"],
  };
}

function mount(
  terrain?: LiveRunContext["terrain"],
  loadModule?: LiveRunContext["loadModule"],
  delays?: LiveRunContext["delays"],
) {
  predictions = 0;
  given = [];
  stop = startLiveRun({
    readElsewhere: () => readElsewhere,
    watchReadElsewhere: (onChange) => {
      readerArrived = onChange;
      return () => {};
    },
    onRun: (run) => given.push(run),
    watch: h.watch,
    paths: () => keplerSource,
    terrain,
    ...(loadModule ? { loadModule } : {}),
    ...(delays ? { delays } : {}),
    client: workerOf(),
    ...(superseding ? { spanClient: workerOf() } : {}),
  });
}

const craft = () =>
  flightWire(editorWire("editor-two-stage"), bodies() as never, UT, {
    node: false,
  });

/** One module of a part that draws or makes charge, as `vessel.flightModel` lists it. */
const powerRow = (kind: string, rate: number, panel: boolean) => ({
  module: kind,
  kind,
  rate,
  onByDefault: true,
  demand: "constant",
  panel: panel
    ? {
        shape: "flat",
        tracking: true,
        normal: { x: 0, y: 0, z: 1 },
        sunCurve: [],
      }
    : null,
});

/**
 * The craft with the given power rows on its probe core, which holds 10 units
 * of charge, and none on any other part.
 */
function poweredCraft(
  rows: ReturnType<typeof powerRow>[],
  charge = 10,
  capacity = 10,
) {
  const wire = craft();
  const copy: {
    "vessel.parts": {
      parts: {
        id: string;
        resources?: Record<
          string,
          { amount: number; maxAmount: number } | null
        >;
      }[];
    };
    "vessel.flightModel": { parts: { id: string; power?: unknown[] }[] };
  } = JSON.parse(JSON.stringify(wire));
  const core = copy["vessel.parts"].parts[0].id;
  for (const part of copy["vessel.parts"].parts) {
    const held = part.resources?.ElectricCharge;
    if (!held) continue;
    held.amount = part.id === core ? charge : 0;
    held.maxAmount = part.id === core ? capacity : 0;
  }
  for (const part of copy["vessel.flightModel"].parts)
    part.power = part.id === core ? rows : [];
  return {
    ...wire,
    "vessel.parts": copy["vessel.parts"],
    "vessel.flightModel": copy["vessel.flightModel"],
  };
}

function hear(
  over: Record<string, unknown> & { craft?: ReturnType<typeof craft> } = {},
  at = UT,
) {
  const wire = over.craft ?? craft();
  if (!over.bodiesLast)
    h.say("trackingStation.bodies", over.bodies ?? bodies(), at);
  h.say("vessel.parts", wire["vessel.parts"], at);
  h.say("vessel.flightModel", wire["vessel.flightModel"], at);
  h.say("vessel.structure", over.structure ?? wire["vessel.structure"], at);
  h.say("vessel.identity", over.identity ?? wire["vessel.identity"], at);
  h.say("vessel.control", over.control ?? control(), at);
  h.say(
    "vessel.attitude",
    over.attitude ?? { heading: 90, pitch: 0, roll: 0 },
    at,
  );
  h.say("system.uplink.pending", { pending: over.pending ?? [] }, at);
  h.say("dv.stages", [{ stage: 0, burnTime: 60 }], at);
  h.say("vessel.target", over.target ?? null, at);
  h.say(
    "vessel.flight",
    over.flight ??
      (over.terrain === false
        ? FLIGHT
        : { ...FLIGHT, altitudeTerrain: FLIGHT.altitudeAsl }),
    at,
  );
  h.say("vessel.orbit", over.orbit ?? wire["vessel.orbit"], at);
  if (over.bodiesLast)
    h.say("trackingStation.bodies", over.bodies ?? bodies(), at);
}

/** An orbit that comes down: its low point is under the surface, and the craft is at its high point. */
const FALLING = () => ({
  ...craft()["vessel.orbit"],
  sma: 660_000,
  ecc: 0.2,
  meanAnomalyAtEpoch: Math.PI,
});

beforeEach(() => {
  setLiveRun(undefined);
  h = hub();
  readElsewhere = true;
  readerArrived = () => {};
  superseding = false;
});

afterEach(() => {
  stop?.();
});

describe("the live run's controller", () => {
  it("flies a run from the readings and gives it to the store", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const run = liveRunNow();
    expect(run?.notKnown).toBeUndefined();
    const state = run?.stateAt(UT + 600);
    expect(state?.altitudeAsl).toBeCloseTo(700_000 - KERBIN_RADIUS, -2);
    expect(state?.referenceBodyIndex).toBe(1);
    expect(run?.gaps).toEqual([]);
    expect(run?.endReason).toBe("one orbit ahead");
  });

  it("states what a model that flew the run leaves out, as the run's gaps", async () => {
    registerPredictionModel({
      id: "test.failures",
      deps: [],
      build: () => ({
        id: "test.failures",
        gaps: [{ id: "failures", label: "Engine failures are not predicted" }],
      }),
    });
    try {
      mount();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      expect(liveRunNow()?.gaps).toEqual(["Engine failures are not predicted"]);
      const flown = given.at(-1);
      if (!flown) throw new Error("no run was given");
      expect(
        runFromRelay(JSON.parse(JSON.stringify(flown.relayed()))).gaps,
      ).toEqual(["Engine failures are not predicted"]);
    } finally {
      clearPredictionModels();
      registerLabModel();
    }
  });

  it("lists what a model places in the surroundings on the run's events, a past one included", async () => {
    registerPredictionModel({
      id: "test.weather",
      deps: [],
      build: () => ({
        id: "test.weather",
        environmentEvents: [
          { id: "storm-0", kind: "storm-departs", atUt: UT - 60 },
          { id: "storm-0", kind: "storm-arrives", atUt: UT + 120 },
        ],
      }),
    });
    try {
      mount();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const got = (liveRunNow()?.events ?? [])
        .filter((e) => e.kind === "environment")
        .map((e) => [e.environment?.kind, e.ut]);
      expect(got).toEqual([
        ["storm-departs", UT - 60],
        ["storm-arrives", UT + 120],
      ]);
    } finally {
      clearPredictionModels();
      registerLabModel();
    }
  });

  it("flies once the bodies are heard, when every other reading came first", async () => {
    mount();
    hear({ bodiesLast: true });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    expect(liveRunNow()?.notKnown).toBeUndefined();
  });

  it("is known all the way for a run that stays above the highest terrain, and asks no terrain", async () => {
    let asks = 0;
    mount(() => ({
      label: "terrain",
      heights: async () => {
        asks += 1;
        return [0];
      },
    }));
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    await new Promise((r) => setTimeout(r, 50));
    expect(liveRunNow()?.endReason).toBe("one orbit ahead");
    expect(liveRunNow()?.gaps).toEqual([]);
    expect(asks).toBe(0);
  });

  it("ends the run where the craft comes to the highest terrain when the game gives no ground", async () => {
    mount();
    hear({ orbit: FALLING() });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const run = liveRunNow();
    expect(run?.endReason).toMatch(
      /^the ground ahead of the craft is not known below 6\.8\s*km, the highest terrain of Kerbin$/,
    );
    expect(run?.gaps).toEqual([]);
    /* Nothing past that moment is read as the ground being anywhere. */
    expect(run?.stateAt((run?.endUt ?? 0) + 1)).toBeUndefined();
    expect(run?.stateAt(run?.endUt ?? 0)?.altitudeAsl).toBeLessThanOrEqual(
      6_761 + 500,
    );
  });

  it("is not known when the body states no highest terrain", async () => {
    mount();
    const noTerrain = bodies();
    const kerbin = noTerrain.bodies[1] as Record<string, unknown>;
    kerbin.highestTerrain = null;
    hear({ orbit: FALLING(), bodies: noTerrain });
    await vi.waitFor(() =>
      expect(liveRunNow()?.notKnown).toContain(
        "the highest terrain of Kerbin is not stated",
      ),
    );
  });

  it("flies the run again down to the ground the game gives where it meets it, until the two agree", async () => {
    const asked: unknown[] = [];
    mount(() => ({
      label: "terrain",
      heights: async (body, points) => {
        asked.push([body, points.length]);
        return points.map(() => 1_500);
      },
    }));
    hear({ orbit: FALLING() });
    /* The run is flown twice for real: over a second on an idle machine, so the one second `waitFor` allows by default is lost under load. */
    await vi.waitFor(
      () =>
        expect(liveRunNow()?.endReason).toBe("the craft reaches the ground"),
      { timeout: 30_000 },
    );
    expect(predictions).toBeGreaterThanOrEqual(2);
    expect(liveRunNow()?.gaps).toEqual([]);
    expect(asked.length).toBeGreaterThanOrEqual(1);
    expect(asked[0]).toEqual(["Kerbin", expect.any(Number)]);
    /* Ground at 1500 m is met well above sea level. */
    expect(
      liveRunNow()?.stateAt(liveRunNow()?.endUt ?? 0)?.altitudeAsl,
    ).toBeGreaterThan(1_000);
  });

  it("ends where the craft comes to the highest terrain when the game gives no height for the places", async () => {
    mount(() => ({ label: "terrain", heights: async () => undefined }));
    hear({ orbit: FALLING() });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    await vi.waitFor(() =>
      expect(liveRunNow()?.endReason).toContain("highest terrain of Kerbin"),
    );
  });

  it("is not known when the ground under a craft at rest is not read", async () => {
    mount();
    const wire = craft();
    hear({ terrain: false });
    h.say(
      "vessel.identity",
      Object.assign({}, wire["vessel.identity"], { situation: 0 }),
    );
    await vi.waitFor(() =>
      expect(liveRunNow()?.notKnown).toBe(
        "the ground height under the craft is not read",
      ),
    );
  });

  it("does not fly again for a reading that changes nothing it is flown against", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    hear({}, UT + 5);
    await new Promise((r) => setTimeout(r, 30));
    expect(predictions).toBe(flown);
  });

  it("keeps one run through 200 samples of a stable orbit while SAS holds the attitude and its axis outputs come and go", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    const orbit = craft()["vessel.orbit"];
    const sma = KERBIN_RADIUS + FLIGHT.altitudeAsl;
    const rate = Math.sqrt(3.5316e12 / sma ** 3);
    /* SAS writes its own corrections into the axes, so each sample finds some of them at zero and some not. */
    const wobble = (i: number) => ({
      pitch: i % 2 === 0 ? 0.0063 : 0,
      yaw: i % 3 === 0 ? 0 : -0.0002,
      roll: i % 5 === 0 ? 0 : -8.3e-5,
    });
    for (let i = 1; i <= 200; i++) {
      hear(
        {
          control: control(wobble(i)),
          flight: {
            ...FLIGHT,
            altitudeTerrain: FLIGHT.altitudeAsl,
            orbitalSpeed: Math.sqrt(3.5316e12 / sma),
          },
          orbit: {
            ...orbit,
            epoch: UT + i,
            meanAnomalyAtEpoch: rate * i,
          },
        },
        UT + i,
      );
      await new Promise((r) => setTimeout(r, 0));
    }
    await new Promise((r) => setTimeout(r, 30));
    expect(predictions).toBe(flown);
  });

  describe("a model with figures measured anew at every reading", () => {
    afterEach(() => {
      vi.restoreAllMocks();
      clearPredictionModels();
      registerLabModel();
    });

    /** A model whose figures are taken from a reading, among them one in a field no rule here names. */
    const measuredModel = () =>
      registerPredictionModel({
        id: "test.measured",
        deps: ["test.measured"],
        build: (topics: Record<string, unknown>) => {
          const face = topics["test.measured"];
          if (typeof face !== "number") return undefined;
          const model = {
            id: "test.measured",
            conditions: [
              {
                id: "cold",
                resource: "_cold",
                atOrBelow: 1e18,
                effects: [],
                followedBy: { afterSeconds: 999.7 * face, mark: "Cold" },
              },
            ],
            addedLater: { deep: [{ figure: face }] },
          };
          return { ...model, bounds: { least: model, most: model } };
        },
      } as never);

    const settle = () => new Promise((r) => setTimeout(r, 30));

    const begin = async () => {
      measuredModel();
      mount();
      h.say("test.measured", 2.5);
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      await settle();
      return predictions;
    };

    it("keeps one run through 200 readings while every figure moves a little each time", async () => {
      const flown = await begin();
      for (let i = 1; i <= 200; i++) {
        h.say("test.measured", 2.5 * (1 + i * 1e-4));
        await new Promise((r) => setTimeout(r, 0));
      }
      await settle();
      expect(predictions).toBe(flown);
    });

    it("does not fly for a figure that more than doubles between two readings", async () => {
      const flown = await begin();
      h.say("test.measured", 6);
      await settle();
      expect(predictions).toBe(flown);
    });

    it("does not fly for a figure that keeps swinging, however long it does", async () => {
      let wall = 1_000_000;
      vi.spyOn(Date, "now").mockImplementation(() => wall);
      const flown = await begin();
      for (let i = 1; i <= 200; i++) {
        wall += 1_200;
        h.say("test.measured", i % 2 === 0 ? 2.5 : 3.5);
        await new Promise((r) => setTimeout(r, 0));
      }
      await settle();
      expect(predictions).toBe(flown);
    });

    it("does not fly however far small moves carry a figure from what the run was flown with", async () => {
      const flown = await begin();
      for (const face of [2.9, 3.3, 3.7, 4.1, 4.5, 4.9, 5.3, 9, 25]) {
        h.say("test.measured", face);
        await new Promise((r) => setTimeout(r, 0));
      }
      await settle();
      expect(predictions).toBe(flown);
    });
  });

  describe("a device of the craft's own", () => {
    const rows = (on: boolean, servo: number, panel: number) => [
      { ...powerRow("light", -0.001, false), onByDefault: on },
      { ...powerRow("servo", servo, false), demand: "rotor" },
      powerRow("solarPanel", panel, true),
    ];
    const settle = () => new Promise((r) => setTimeout(r, 40));
    const begin = async () => {
      mount();
      hear({ craft: poweredCraft(rows(true, -0.001, 0.0015), 5000, 10000) });
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      await settle();
      return predictions;
    };
    const say = (on: boolean, servo: number, panel: number) =>
      h.say(
        "vessel.flightModel",
        poweredCraft(rows(on, servo, panel), 5000, 10000)["vessel.flightModel"],
        UT,
      );

    it("flies once when it is switched off", async () => {
      const flown = await begin();
      say(false, -0.001, 0.0015);
      await settle();
      expect(predictions).toBe(flown + 1);
    });

    it("flies once when a servo is set to draw another amount", async () => {
      const flown = await begin();
      say(true, -0.0025, 0.0015);
      await settle();
      expect(predictions).toBe(flown + 1);
    });

    it("does not fly for what a panel is read to make", async () => {
      const flown = await begin();
      for (const made of [0.0021, 0.0004, 0.0033]) {
        say(true, -0.001, made);
        await new Promise((r) => setTimeout(r, 0));
      }
      await settle();
      expect(predictions).toBe(flown);
    });
  });

  it("keeps a newer run standing while what it is flown against changes faster than a flight lands", async () => {
    superseding = true;
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    const orbit = craft()["vessel.orbit"];
    /* A flight takes 20 ms here and the stage changes every 5 ms. */
    let newest = UT;
    for (let i = 1; i <= 40; i++) {
      const wire = craft();
      h.say(
        "vessel.structure",
        Object.assign({}, wire["vessel.structure"], { currentStage: i % 2 }),
        UT + i,
      );
      h.say("vessel.orbit", { ...orbit, epoch: UT + i }, UT + i);
      await new Promise((r) => setTimeout(r, 5));
      if (i === 30) newest = liveRunNow()?.startUt ?? UT;
    }
    expect(newest).toBeGreaterThan(UT + 10);
    expect(predictions - flown).toBeLessThan(20);
  });

  it("flies an empty run again less and less often while its reason lasts", async () => {
    mount();
    const noTerrain = bodies();
    const kerbin = noTerrain.bodies[1] as Record<string, unknown>;
    kerbin.highestTerrain = null;
    hear({ orbit: FALLING(), bodies: noTerrain });
    await vi.waitFor(() => expect(liveRunNow()?.notKnown).toBeDefined());
    const empty = () => given.filter((run) => run?.notKnown !== undefined);
    const first = empty().length;
    for (let i = 1; i <= 40; i++) {
      h.say("vessel.orbit", { ...FALLING(), epoch: UT + i }, UT + i);
      await new Promise((r) => setTimeout(r, 2));
    }
    await new Promise((r) => setTimeout(r, 30));
    /* Retried at the 1st, 3rd, 7th, 15th and 31st reading after it. */
    expect(empty().length - first).toBe(5);
  });

  describe("through a flight from the pad to the sea", () => {
    let wall: number;
    let flights: { because: string }[];
    const heardLog = {
      send(entries: readonly { message: string; context?: unknown }[]) {
        for (const entry of entries) {
          if (!entry.message.endsWith("flight started")) continue;
          const context = entry.context;
          if (typeof context !== "object" || context === null) continue;
          if (!("because" in context)) continue;
          if (typeof context.because !== "string") continue;
          flights.push({ because: context.because });
        }
      },
    };

    beforeEach(() => {
      wall = 1_000_000;
      flights = [];
      vi.spyOn(Date, "now").mockImplementation(() => wall);
      logger.setEnabled(true);
      logger.addTransport(heardLog as never);
      /* The face the craft shows the body it orbits, as a supplies model measures it at each reading. */
      registerPredictionModel({
        id: "test.measured",
        deps: ["test.measured"],
        build: (topics: Record<string, unknown>) => {
          const face = topics["test.measured"];
          if (typeof face !== "number") return undefined;
          const model = {
            id: "test.measured",
            conditions: [
              {
                id: "cold",
                resource: "_cold",
                atOrBelow: 1e18,
                effects: [],
                followedBy: { afterSeconds: 999.7 * face, mark: "Cold" },
              },
            ],
          };
          return { ...model, bounds: { least: model, most: model } };
        },
      } as never);
    });

    afterEach(() => {
      logger.removeTransport(heardLog as never);
      logger.setEnabled(false);
      vi.restoreAllMocks();
      clearPredictionModels();
      registerLabModel();
    });

    const sma = KERBIN_RADIUS + FLIGHT.altitudeAsl;
    const rate = Math.sqrt(3.5316e12 / sma ** 3);
    let ut = UT;
    let sample = 0;
    let now: {
      situation: Situation;
      stage: number;
      throttle: number;
      sas: boolean;
    };

    /**
     * One reading of every Topic, as the game sends them: the craft further
     * round its orbit, SAS writing its own corrections into the axes, and the
     * measured face swinging between 2 and 6 square metres over 300 readings.
     */
    const reading = async (seconds: number) => {
      sample += 1;
      ut += seconds;
      wall += 1_200;
      const wire = craft();
      h.say("test.measured", 4 + 2 * Math.sin((2 * Math.PI * sample) / 300));
      h.say(
        "vessel.structure",
        Object.assign({}, wire["vessel.structure"], {
          currentStage: now.stage,
        }),
        ut,
      );
      h.say(
        "vessel.identity",
        Object.assign({}, wire["vessel.identity"], {
          situation: now.situation,
        }),
        ut,
      );
      h.say(
        "vessel.control",
        control({
          sas: now.sas,
          throttle: now.throttle,
          pitch: now.sas && sample % 2 === 0 ? 0.0063 : 0,
          yaw: now.sas && sample % 3 !== 0 ? -0.0002 : 0,
          roll: now.sas && sample % 5 !== 0 ? -8.3e-5 : 0,
        }),
        ut,
      );
      h.say(
        "vessel.flight",
        {
          ...FLIGHT,
          altitudeTerrain: FLIGHT.altitudeAsl,
          orbitalSpeed: Math.sqrt(3.5316e12 / sma),
        },
        ut,
      );
      h.say(
        "vessel.orbit",
        {
          ...wire["vessel.orbit"],
          epoch: ut,
          meanAnomalyAtEpoch: rate * (ut - UT),
        },
        ut,
      );
      await new Promise((r) => setTimeout(r, 0));
    };

    /** Hears `count` readings `seconds` of game time apart, and returns how many runs were started for each reason over them. */
    const phase = async (count: number, seconds = 1.2) => {
      const from = flights.length;
      for (let i = 0; i < count; i++) await reading(seconds);
      await new Promise((r) => setTimeout(r, 60));
      const counts: Record<string, number> = {};
      for (const { because } of flights.slice(from))
        counts[because] = (counts[because] ?? 0) + 1;
      return counts;
    };

    const CHANGED = "what the run is flown against changed";

    it("starts a run for each thing the pilot or the flight changes, and none for a figure that keeps swinging", async () => {
      ut = UT;
      sample = 0;
      now = {
        situation: Situation.PreLaunch,
        stage: 1,
        throttle: 0,
        sas: true,
      };
      mount();
      h.say("test.measured", 4);
      hear({}, UT);
      await phase(1);

      /* Launch, 60 readings: throttle up, lift off, stage, leave the air, throttle down, reach orbit. */
      const launch: Record<string, number> = {};
      const steps: (() => void)[] = [
        () => {
          now.throttle = 1;
        },
        () => {
          now.situation = Situation.Flying;
        },
        () => {
          now.stage = 0;
        },
        () => {
          now.situation = Situation.SubOrbital;
        },
        () => {
          now.throttle = 0;
        },
        () => {
          now.situation = Situation.Orbiting;
        },
      ];
      for (const step of steps) {
        step();
        for (const [because, n] of Object.entries(await phase(10)))
          launch[because] = (launch[because] ?? 0) + n;
      }

      /* A steady orbit under SAS, 200 readings over four minutes. */
      const orbit = await phase(200);

      /* Warp, 60 readings 100 s of game time apart over 72 s: SAS is off and the axes are still. */
      now.sas = false;
      const offSas = await phase(1);
      const warp = await phase(60, 100);

      /* Re-entry, 50 readings: burn, burn out, fall below orbit, meet the air, splash down. */
      now.sas = true;
      await phase(1);
      const reentry: Record<string, number> = {};
      const down: (() => void)[] = [
        () => {
          now.throttle = 1;
        },
        () => {
          now.throttle = 0;
        },
        () => {
          now.situation = Situation.SubOrbital;
        },
        () => {
          now.situation = Situation.Flying;
        },
        () => {
          now.situation = Situation.Splashed;
        },
      ];
      for (const step of down) {
        step();
        for (const [because, n] of Object.entries(await phase(10)))
          reentry[because] = (reentry[because] ?? 0) + n;
      }

      /* Six things change over the launch, and the swinging face adds none. */
      expect(launch[CHANGED]).toBe(6);
      /* Nothing changes in orbit or through the warp but the face, which is measured and so flies nothing. */
      expect(orbit[CHANGED] ?? 0).toBe(0);
      expect(offSas[CHANGED]).toBe(1);
      expect(warp[CHANGED] ?? 0).toBe(0);
      /* Five things change over the re-entry. */
      expect(reentry[CHANGED]).toBe(5);
    }, 60_000);

    /** One tick of a recorded flight: the game time and the payload of each Topic heard at it. */
    interface Tick {
      ut: number;
      topics: Record<string, Record<string, unknown> | undefined>;
    }
    const hero: Tick[] = recordedFlights["hero-flight"];
    const descent: Tick[] = recordedFlights["landing-sea-descent"];
    const orbiting = hero.findIndex(
      (tick) =>
        tick.topics["vessel.identity"]?.situation === Situation.Orbiting,
    );

    /** The test craft's readings with the recording's orbit, flight, controls, attitude, situation and stage. */
    const recorded = (tick: Tick) => {
      const t = tick.topics;
      return {
        orbit: t["vessel.orbit"],
        flight: t["vessel.flight"],
        ...(t["vessel.control"]
          ? {
              control: {
                ...control(),
                ...t["vessel.control"],
                speedMode: SpeedDisplayMode.Orbit,
                flyByWire: false,
              },
            }
          : {}),
        ...(t["vessel.attitude"] ? { attitude: t["vessel.attitude"] } : {}),
        identity: Object.assign({}, craft()["vessel.identity"], {
          situation: t["vessel.identity"]?.situation ?? Situation.Flying,
        }),
        ...(t["vessel.structure"]
          ? {
              structure: Object.assign({}, craft()["vessel.structure"], {
                currentStage: Number(t["vessel.structure"].currentStage) - 1,
              }),
            }
          : {}),
      };
    };

    /** The flights started for a change while the ticks are heard one at a time by a controller mounted for them. */
    const changeFlights = async (ticks: Tick[]) => {
      flights = [];
      mount();
      for (const tick of ticks) {
        wall += 1200;
        hear(recorded(tick), tick.ut);
        await new Promise((r) => setTimeout(r, 5));
      }
      await new Promise((r) => setTimeout(r, 100));
      stop?.();
      return flights.filter(
        (flight) => flight.because === "what the run is flown against changed",
      ).length;
    };

    /**
     * How many times a Topic differs from the tick before in what the run is
     * flown against. The Topics of a tick are heard one after another, so a
     * tick that moves two of them can fly twice.
     */
    const changesIn = (ticks: Tick[]) => {
      const seen = ticks.map((tick) => {
        const { control: held, identity, structure } = recorded(tick);
        return [
          JSON.stringify(identity.situation),
          JSON.stringify(structure?.currentStage),
          JSON.stringify([held?.throttle, held?.sas, held?.sasMode]),
        ];
      });
      return seen.reduce(
        (sum, now, i) =>
          sum +
          (i === 0 ? 0 : now.filter((s, k) => s !== seen[i - 1][k]).length),
        0,
      );
    };

    it("flies for no more than each change of stage, throttle, SAS or situation through a recorded launch", async () => {
      const climb = hero.slice(0, orbiting);
      const changes = changesIn(climb);
      const flown = await changeFlights(climb);
      expect(changes).toBe(28);
      expect(flown).toBeGreaterThan(changes / 2);
      expect(flown).toBeLessThanOrEqual(1 + changes);
    });

    it("flies once through a recorded orbit under SAS, heard at every tick and at every eighth as warp spaces them", async () => {
      const orbit = hero.slice(orbiting);
      expect(changesIn(orbit)).toBe(0);
      expect(await changeFlights(orbit)).toBe(1);
      expect(await changeFlights(orbit.filter((_, i) => i % 8 === 0))).toBe(1);
    });

    it("flies once through a recorded descent to the sea", async () => {
      expect(await changeFlights(descent)).toBe(1);
    });
  });

  describe("with a chart asking for spans while the live run is being flown", () => {
    /** A reading of the craft as a span holds it, from the wire. */
    const reading = (topic: string, wire: unknown) =>
      ({
        validAt: UT,
        payload:
          wire === null
            ? null
            : wrapTopicPayload(topic as never, wire as never),
        meta: makeMeta({
          validAt: UT,
          deliveredAt: UT,
          source: "vessel:fixture",
          quality: Quality.OnRails,
        }),
        epoch: 0,
      }) as TimelinePoint<unknown>;

    /** Asks for the span from the first readings to `seconds` after them, as a chart at warp does. */
    const askSpan = (key: string, seconds: number) => {
      const wire = craft();
      return spanRunFor(key, () => ({
        fromUt: UT,
        toUt: UT + seconds,
        readings: {
          "vessel.orbit": reading("vessel.orbit", wire["vessel.orbit"]),
          "vessel.parts": reading("vessel.parts", wire["vessel.parts"]),
          "vessel.flightModel": reading(
            "vessel.flightModel",
            wire["vessel.flightModel"],
          ),
          "vessel.structure": reading(
            "vessel.structure",
            wire["vessel.structure"],
          ),
          "vessel.identity": reading(
            "vessel.identity",
            wire["vessel.identity"],
          ),
          "vessel.control": reading("vessel.control", control()),
          "trackingStation.bodies": reading("trackingStation.bodies", bodies()),
        },
      }));
    };

    it("leaves the live run standing when a span is sent while its flight is in the air", async () => {
      superseding = true;
      mount();
      hear();
      askSpan("span-1", 10);
      askSpan("span-2", 600);

      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      await vi.waitFor(() => expect(askSpan("span-1", 10)).not.toBe("asking"));
      expect(given.filter((run) => run?.notKnown !== undefined)).toEqual([]);
      expect(liveRunNow()?.notKnown).toBeUndefined();
    });
  });

  describe("when the game is taken back to an earlier time", () => {
    /** The same craft as the game reads it this long before the first readings, as after a quickload. */
    const earlier = (seconds: number) =>
      flightWire(
        editorWire("editor-two-stage"),
        bodies() as never,
        UT - seconds,
        { node: false },
      );

    it("takes away the run flown from the later readings, which says nothing of the craft's path from here", async () => {
      mount();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));

      hear({ craft: earlier(3_000) }, UT - 3_000);

      expect(liveRunNow()).toBeUndefined();
    });

    it("flies again from the earlier readings, so the instants after them are covered", async () => {
      mount();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));

      hear({ craft: earlier(3_000) }, UT - 3_000);

      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT - 3_000));
      expect(liveRunNow()?.stateAt(UT - 2_990)).toBeDefined();
    });

    it("lands no flight that was in the air from the later readings", async () => {
      mount();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const wire = craft();
      h.say("vessel.control", control({ throttle: 0.5 }), UT + 10);
      h.say(
        "vessel.orbit",
        { ...wire["vessel.orbit"], epoch: UT + 10 },
        UT + 10,
      );

      hear({ craft: earlier(3_000) }, UT - 3_000);

      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT - 3_000));
      await new Promise((r) => setTimeout(r, 30));
      expect(liveRunNow()?.startUt).toBe(UT - 3_000);
    });
  });

  describe("a model whose levels move with every reading", () => {
    afterEach(() => clearPredictionModels());

    /** A model whose levels are taken from a reading, as a crew's stress and its stores are. */
    const levels = () =>
      registerPredictionModel({
        id: "test.crew",
        deps: ["test.crew"],
        build: (topics: Record<string, unknown>) => {
          const level = topics["test.crew"];
          if (typeof level !== "number") return undefined;
          const model = {
            id: "test.crew",
            stores: [{ resource: "_data", capacity: 10, amount: level }],
            conditions: [
              {
                id: "stress",
                resource: "_stress",
                atOrBelow: 1e18,
                effects: [],
                followedBy: {
                  afterSeconds: 1000,
                  startsAt: level,
                  mark: "Stress",
                },
              },
            ],
          };
          return { ...model, bounds: { least: model, most: model } };
        },
      } as never);

    it("does not fly again for them", async () => {
      levels();
      mount();
      h.say("test.crew", 0.1);
      hear();
      h.say("test.crew", 0.1);
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      await new Promise((r) => setTimeout(r, 30));
      const flown = predictions;
      for (let i = 1; i <= 4; i++) {
        h.say("test.crew", 0.1 + i * 1e-4);
        await new Promise((r) => setTimeout(r, 30));
      }
      expect(predictions).toBe(flown);
    });

    it("flies again for a level that jumps", async () => {
      levels();
      mount();
      h.say("test.crew", 0.1);
      hear();
      h.say("test.crew", 0.1);
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      await new Promise((r) => setTimeout(r, 30));
      const flown = predictions;
      h.say("test.crew", 0.6);
      /* The run that stands gave 0.1 for this moment, and the next reading of the orbit is what a run can be flown from. */
      h.say("vessel.orbit", craft()["vessel.orbit"], UT + 1);
      await vi.waitFor(() => expect(predictions).toBe(flown + 1));
    });
  });

  describe("asking where the bodies are", () => {
    let bodyAsks: number;

    /** Mounts with a provider that counts each body it is asked to place over a flight, which is more than the one instant a body's turning is asked at. */
    const mountCounting = () => {
      bodyAsks = 0;
      const counting = {
        ...keplerSource,
        bodies: (...args: Parameters<typeof keplerSource.bodies>) => {
          if (args[0].uts.length > 1) bodyAsks += 1;
          return keplerSource.bodies(...args);
        },
      };
      predictions = 0;
      given = [];
      stop = startLiveRun({
        readElsewhere: () => readElsewhere,
        watch: h.watch,
        paths: () => counting,
        client: {
          predict: async (request) => {
            predictions += 1;
            return predict(request.input, {
              paths: request.paths,
              batches: request.batches,
              maxTime: request.maxTime,
            });
          },
        },
      });
    };

    /** The bodies with every orbit fitted again, as a provider that models them sends with each message. */
    const refitted = (by: number) => {
      const listed = bodies();
      return {
        ...listed,
        bodies: listed.bodies.map((b) =>
          "orbit" in b && b.orbit
            ? {
                ...b,
                orbit: { ...b.orbit, sma: b.orbit.sma * (1 + by) },
                horizon: {
                  kind: PropagationHorizonKind.Until,
                  trajectoryKind: TrajectoryKind.Integrated,
                  untilUt: UT + 1e7,
                },
              }
            : b,
        ),
      };
    };

    /** Has the run flown again from `at`, by a command sent then. */
    const flyFrom = async (at: number) => {
      h.say("trackingStation.bodies", refitted((at - UT) * 1e-12), at);
      h.say("vessel.orbit", { ...craft()["vessel.orbit"], epoch: at }, at);
      h.say(
        "system.uplink.pending",
        { pending: [pendingEntry({ id: String(at), dispatchedAt: at })] },
        at,
      );
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(at));
    };

    it("asks once for the flights that start and end inside what was answered, while every message fits the orbits again", async () => {
      mountCounting();
      hear({ bodies: refitted(0) });
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const asked = bodyAsks;
      expect(asked).toBeGreaterThan(0);
      for (const at of [UT + 1, UT + 2, UT + 3, UT + 60]) await flyFrom(at);
      expect(predictions).toBeGreaterThanOrEqual(5);
      expect(bodyAsks).toBe(asked);
      expect(liveRunNow()?.notKnown).toBeUndefined();
    });

    it("asks again for a flight that ends past what was answered", async () => {
      mountCounting();
      hear({ bodies: refitted(0) });
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const asked = bodyAsks;
      /* One turn of the craft's orbit is under 2,000 s, and the bodies were asked over two of them. */
      await flyFrom(UT + 10_000);
      /* Kerbin and the Mun, each by the accurate answer and by the analytic one. */
      expect(bodyAsks - asked).toBeGreaterThanOrEqual(4);
    });

    it("asks again when the game lists other bodies", async () => {
      mountCounting();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const asked = bodyAsks;
      const listed = bodies();
      h.say(
        "trackingStation.bodies",
        { ...listed, bodies: listed.bodies.slice(0, -1) },
        UT + 1,
      );
      h.say(
        "vessel.orbit",
        { ...craft()["vessel.orbit"], epoch: UT + 1 },
        UT + 1,
      );
      h.say(
        "system.uplink.pending",
        { pending: [pendingEntry({ id: "other", dispatchedAt: UT + 1 })] },
        UT + 1,
      );
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT + 1));
      expect(bodyAsks).toBeGreaterThan(asked);
    });
  });

  it("flies again when a command is sent, and applies it when it arrives", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const before = liveRunNow()?.stateAt(UT + 200)?.ecc;
    const flown = predictions;
    hear({
      pending: [
        pendingEntry({
          commandedValue: 1,
          predictedArrivalUt: UT + 20,
        }),
      ],
    });
    await vi.waitFor(() => expect(predictions).toBeGreaterThan(flown));
    await vi.waitFor(() => {
      const after = liveRunNow()?.stateAt(UT + 200)?.ecc;
      expect(after).toBeGreaterThan((before ?? 0) + 0.01);
    });
  });

  it("is not known while something other than the held controls steers the craft", async () => {
    mount();
    hear({ control: control({ flyByWire: true }) });
    await vi.waitFor(() =>
      expect(liveRunNow()?.notKnown).toBe(
        "a fly-by-wire override is steering the craft",
      ),
    );
  });

  it("is not known for a craft whose aerodynamics no model here flies", async () => {
    mount();
    const wire = craft();
    hear();
    h.say(
      "vessel.flightModel",
      Object.assign({}, wire["vessel.flightModel"], { aerodynamics: "far" }),
    );
    await vi.waitFor(() =>
      expect(liveRunNow()?.notKnown).toContain("no aero model"),
    );
  });

  describe("a craft the game flies with a mod's aerodynamics", () => {
    const registerFar = () =>
      registerAeroModel({
        id: "far",
        module: { url: "blob:far", export: "far" },
        deps: ["aero.editorTables" as never],
        data: ((topics: Record<string, unknown>) =>
          topics["aero.editorTables"]
            ? { value: topics["aero.editorTables"] }
            : null) as never,
      });
    const hearFar = () => {
      hear();
      h.say(
        "vessel.flightModel",
        Object.assign({}, craft()["vessel.flightModel"], {
          aerodynamics: "far",
        }),
      );
    };

    afterEach(() => clearAeroModels());

    it("flies it by the aero model registered for it, with that model's data", async () => {
      registerFar();
      mount();
      h.say("aero.editorTables", { tables: "first" });
      hearFar();
      await vi.waitFor(() =>
        expect(lastAero?.data).toEqual({ tables: "first" }),
      );
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      expect(liveRunNow()?.notKnown).toBeUndefined();
      expect(lastAero?.module).toEqual({ url: "blob:far", export: "far" });
    });

    it("is not known until the model's data arrives, and flies again when the data changes", async () => {
      registerFar();
      mount();
      hearFar();
      await vi.waitFor(() =>
        expect(liveRunNow()?.notKnown).toContain("no aero model"),
      );
      h.say("aero.editorTables", { tables: "first" });
      await vi.waitFor(() => expect(liveRunNow()?.notKnown).toBeUndefined());
      h.say("aero.editorTables", { tables: "second" });
      await vi.waitFor(() =>
        expect(lastAero?.data).toEqual({ tables: "second" }),
      );
    });
  });

  it("flies again for a reading that misses by more than the run has missed before, once a newer orbit reading is in", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const wire = craft();
    /* The first miss at a lead is the first thing measured, so it cannot be outside anything. */
    h.say(
      "vessel.flight",
      {
        ...FLIGHT,
        altitudeAslCentreOfMass: FLIGHT.altitudeAslCentreOfMass + 2,
      },
      UT + 20,
    );
    const flown = predictions;
    /* A later reading that misses by more is outside what was measured before. */
    h.say(
      "vessel.flight",
      {
        ...FLIGHT,
        altitudeAslCentreOfMass: FLIGHT.altitudeAslCentreOfMass + 900,
      },
      UT + 40,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(predictions).toBe(flown);
    const orbit = wire["vessel.orbit"];
    h.say("vessel.orbit", { ...orbit, epoch: UT + 60 }, UT + 60);
    await vi.waitFor(() => expect(predictions).toBeGreaterThan(flown));
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT + 60));
  });

  describe("with nothing reading the run", () => {
    const settle = () => new Promise((r) => setTimeout(r, 40));

    it("flies nothing and asks the provider nothing, whatever the readings do", async () => {
      readElsewhere = false;
      mount();
      hear();
      await settle();
      hear({ control: control({ throttle: 1 }) }, UT + 5);
      await settle();
      expect(predictions).toBe(0);
      expect(liveRunNow()).toBeUndefined();
    });

    it("flies from the readings of that moment as soon as a reading takes a value, which is shown nothing modelled until the run is in", async () => {
      readElsewhere = false;
      mount();
      hear();
      const orbit = craft()["vessel.orbit"] as {
        mu: number;
        sma: number;
        meanAnomalyAtEpoch: number;
      };
      const rate = Math.sqrt(Number(orbit.mu) / Number(orbit.sma) ** 3);
      h.say(
        "vessel.orbit",
        {
          ...orbit,
          epoch: UT + 30,
          meanAnomalyAtEpoch: Number(orbit.meanAnomalyAtEpoch) + rate * 30,
        },
        UT + 30,
      );
      await settle();
      expect(predictions).toBe(0);

      /* The first reading finds no run, and its asking is what flies one. */
      expect(liveRunForReading()).toBeUndefined();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT + 30));
      expect(predictions).toBe(1);
    });

    it("takes the run that stands away when a flight comes due unread, so a later reader is shown none of a spent run", async () => {
      mount();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      readElsewhere = false;
      hear({ control: control({ throttle: 1 }) }, UT + 5);
      await settle();
      expect(predictions).toBe(flown);
      expect(liveRunNow()).toBeUndefined();

      expect(liveRunForReading()).toBeUndefined();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT + 5));
      expect(predictions).toBe(flown + 1);
    });

    it("keeps flying while a reading on this page takes its values", async () => {
      readElsewhere = false;
      mount();
      hear();
      liveRunForReading();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      liveRunForReading();
      hear({ control: control({ throttle: 1 }) }, UT + 5);
      await vi.waitFor(() => expect(predictions).toBeGreaterThan(flown));
      await vi.waitFor(() => expect(liveRunNow()).toBeDefined());
    });

    it("flies at once when a station is attached", async () => {
      readElsewhere = false;
      mount();
      hear();
      await settle();
      expect(predictions).toBe(0);
      readElsewhere = true;
      readerArrived();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    });
  });

  describe("a craft whose root part lies away from its centre of mass", () => {
    /** Metres from the centre of mass to the root part, where the game reads its altimeter. */
    const ROOT_OFFSET = 1.119;
    /** Metres the centre of mass's altitude read differed from the orbit's own, reading by reading. */
    const READ_NOISE = [0.0022, 0.0037, 0.0075, 0.0011, 0.003, 0.0019, 0.0026];

    /** A reading each second of the craft going round with its attitude held, so the root part turns through the vertical once an orbit. */
    const goRound = async (seconds: number, centreOfMass: boolean) => {
      const orbit = craft()["vessel.orbit"] as {
        sma: number;
        mu: number;
        meanAnomalyAtEpoch: number;
      };
      const rate = Math.sqrt(Number(orbit.mu) / Number(orbit.sma) ** 3);
      for (let s = 1; s <= seconds; s++) {
        const at = UT + s;
        h.say(
          "vessel.orbit",
          {
            ...orbit,
            epoch: at,
            meanAnomalyAtEpoch: Number(orbit.meanAnomalyAtEpoch) + rate * s,
          },
          at,
        );
        const centre = FLIGHT.altitudeAsl + READ_NOISE[s % READ_NOISE.length];
        const root = centre + ROOT_OFFSET * Math.sin(rate * (s + 300));
        h.say(
          "vessel.flight",
          {
            ...FLIGHT,
            orbitalSpeed: Math.sqrt(Number(orbit.mu) / Number(orbit.sma)),
            altitudeAsl: root,
            altitudeAslCentreOfMass: centreOfMass ? centre : null,
          },
          at,
        );
        await new Promise((r) => setTimeout(r, 15));
      }
    };

    it("does not fly again at each reading as the root part turns through the vertical", async () => {
      mount();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      await goRound(90, true);
      /* Measured against the root part's altitude this flies again at two readings in three. */
      expect(predictions - flown).toBeLessThan(90 / 4);
      const spread = liveRunNow()?.spreadAt(UT + 90)?.altitudeAsl;
      expect(spread).toBeLessThan(0.1);
    });

    it("measures no altitude where the centre of mass is not read, and never the root part's in its place", async () => {
      mount();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      await goRound(20, false);
      const run = liveRunNow();
      expect(
        run?.spreadAt((run?.startUt ?? UT) + 1)?.altitudeAsl,
      ).toBeUndefined();
    });
  });

  it("does not fly again for an orbit reading that counts the same place from another low point, and does for one further round", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const orbit = craft()["vessel.orbit"];
    const meanAnomaly = Number(orbit.meanAnomalyAtEpoch);
    const turn = (5 * Math.PI) / 180;
    /* A first reading a ten-thousandth of a radian round from the run gives the spread something to hold. */
    h.say(
      "vessel.orbit",
      { ...orbit, meanAnomalyAtEpoch: meanAnomaly + 1e-4 },
      UT + 20,
    );
    await new Promise((r) => setTimeout(r, 30));
    const flown = predictions;
    /* On an orbit near a circle the next reading puts the low point five degrees on and the craft five degrees less far from it: the same place. */
    h.say(
      "vessel.orbit",
      {
        ...orbit,
        argPe: Number(orbit.argPe) + 5,
        meanAnomalyAtEpoch: meanAnomaly - turn,
      },
      UT + 40,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(predictions).toBe(flown);
    h.say(
      "vessel.orbit",
      { ...orbit, meanAnomalyAtEpoch: meanAnomaly + 0.01 },
      UT + 60,
    );
    await vi.waitFor(() => expect(predictions).toBeGreaterThan(flown));
  });

  it("does not fly again for an orbit reading that puts the craft in the same place on an orbit of another eccentricity", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const orbit = craft()["vessel.orbit"];
    /* A first reading a millionth of a radian round from the run gives the spread something to hold. */
    h.say(
      "vessel.orbit",
      {
        ...orbit,
        meanAnomalyAtEpoch: Number(orbit.meanAnomalyAtEpoch) + 1e-6,
      },
      UT + 20,
    );
    await new Promise((r) => setTimeout(r, 30));
    const flown = predictions;
    const run = liveRunNow()?.stateAt(UT + 40);
    const there = run && stateAtEpoch({ ...run, epoch: UT + 40 });
    if (!run || !there) throw new Error("the run places the craft nowhere");
    /*
     * The craft where the run has it, falling towards the body faster by
     * 7.75 millionths of its speed, which is how far a craft's eccentricity
     * about a moon moved in three seconds of one captured flight. Its mean
     * anomaly and low point are then 15 millionths of a radian round from the
     * run's, and the craft is not.
     */
    const far = Math.hypot(...there.pos);
    const fast = Math.hypot(...there.vel);
    const read = elementsFromState(
      {
        position: there.pos,
        velocity: [
          there.vel[0] - (7.75e-6 * fast * there.pos[0]) / far,
          there.vel[1] - (7.75e-6 * fast * there.pos[1]) / far,
          there.vel[2] - (7.75e-6 * fast * there.pos[2]) / far,
        ],
      },
      run.mu,
      UT + 40,
    );
    const degrees = 180 / Math.PI;
    h.say(
      "vessel.orbit",
      {
        ...orbit,
        sma: read.sma,
        ecc: read.ecc,
        inc: read.inc * degrees,
        lan: read.lan * degrees,
        argPe: read.argPe * degrees,
        meanAnomalyAtEpoch: read.meanAnomalyAtEpoch,
        epoch: UT + 40,
      },
      UT + 40,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(predictions).toBe(flown);
  });

  it("flies a craft whose orbit is stamped a physics step before the reading it came in", async () => {
    mount();
    const orbit = craft()["vessel.orbit"];
    const step = 0.019999999552965164;
    const rate = Math.sqrt(Number(orbit.mu) / Number(orbit.sma) ** 3);
    /* The game stamps the orbit of a craft in physics one step before the instant it is read at. */
    hear({
      orbit: {
        ...orbit,
        epoch: UT - step,
        meanAnomalyAtEpoch: Number(orbit.meanAnomalyAtEpoch) - rate * step,
      },
    });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const run = liveRunNow();
    expect(run?.notKnown).toBeUndefined();
    expect(run?.endUt).toBeGreaterThan(UT);
    /* The run starts where the reading puts the craft at the reading's instant, not where it was at the stamp. */
    const began = run?.stateAt(UT);
    const there = stateAtEpoch({ ...orbit, epoch: UT } as never);
    const placed = began && stateAtEpoch({ ...began, epoch: UT });
    if (!there || !placed) throw new Error("the run places the craft nowhere");
    const stamped = stateAtEpoch({
      ...orbit,
      meanAnomalyAtEpoch: Number(orbit.meanAnomalyAtEpoch) - rate * step,
      epoch: UT - step,
    } as never);
    if (!stamped) throw new Error("the orbit places the craft nowhere");
    const from = (p: readonly number[]) =>
      Math.hypot(
        p[0] - placed.pos[0],
        p[1] - placed.pos[1],
        p[2] - placed.pos[2],
      );
    expect(from(there.pos)).toBeLessThan(from(stamped.pos));
  });

  it("does not fly again for orbit readings of a craft a second body pulls off the orbit its last sample had", async () => {
    /*
     * One captured flight about a moon read its craft 3.463e-10 rad from the
     * run 1.04 s after the run began and 1.372e-9 rad from it at 2.08 s: the
     * parent's pull along the craft's way, which the run's provider follows
     * and an orbit carried on from the run's first sample does not. The pull
     * here moves this craft by that first angle in 1.04 s.
     */
    const far = KERBIN_RADIUS + FLIGHT.altitudeAsl;
    const pull = (2 * 3.463e-10 * far) / 1.04 ** 2;
    const pulled = (
      at: { pos: readonly number[]; vel: readonly number[] },
      along: readonly number[],
      dt: number,
    ) => {
      const fast = Math.hypot(...along);
      const push = along.map((a) => (pull * a) / fast);
      return {
        pos: at.pos.map((x, k) => x + 0.5 * push[k] * dt ** 2),
        vel: at.vel.map((v, k) => v + push[k] * dt),
      } as { pos: [number, number, number]; vel: [number, number, number] };
    };
    predictions = 0;
    given = [];
    stop = startLiveRun({
      readElsewhere: () => readElsewhere,
      onRun: (run) => given.push(run),
      watch: h.watch,
      paths: () => ({
        ...keplerSource,
        paths: async (asks) =>
          (await keplerSource.paths(asks))?.map((answer, k) =>
            answer === undefined || answer.kind === "refused" || asks[k].burn
              ? answer
              : {
                  ...answer,
                  states: answer.states.map((state) => ({
                    ut: state.ut,
                    ...pulled(state, asks[k].vel, state.ut - asks[k].ut),
                  })),
                },
          ),
      }),
      client: {
        predict: async (request) => {
          predictions += 1;
          return predict(request.input, {
            paths: request.paths,
            batches: request.batches,
            maxTime: request.maxTime,
          });
        },
      },
    });
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const orbit = craft()["vessel.orbit"];
    const began = liveRunNow()?.stateAt(UT);
    const start = began && stateAtEpoch({ ...began, epoch: UT });
    if (!began || !start) throw new Error("the run places the craft nowhere");
    const degrees = 180 / Math.PI;
    /** The orbit the game reads for the pulled craft `lead` seconds after the run began. */
    const reading = (lead: number) => {
      const carried = stateAtEpoch({
        ...began,
        meanAnomalyAtEpoch:
          began.meanAnomalyAtEpoch +
          Math.sqrt(began.mu / began.sma ** 3) * lead,
        epoch: UT + lead,
      });
      if (!carried) throw new Error("the orbit places the craft nowhere");
      const there = pulled(carried, start.vel, lead);
      const read = elementsFromState(
        { position: there.pos, velocity: there.vel },
        began.mu,
        UT + lead,
      );
      return {
        ...orbit,
        sma: read.sma,
        ecc: read.ecc,
        inc: read.inc * degrees,
        lan: read.lan * degrees,
        argPe: read.argPe * degrees,
        meanAnomalyAtEpoch: read.meanAnomalyAtEpoch,
        epoch: UT + lead,
      };
    };
    const flown = predictions;
    /* The first reading is the first thing measured, and the second is four times as far from the carried-on orbit. */
    h.say("vessel.orbit", reading(1.04), UT + 1.04);
    await new Promise((r) => setTimeout(r, 30));
    h.say("vessel.orbit", reading(2.08), UT + 2.08);
    await new Promise((r) => setTimeout(r, 30));
    expect(predictions).toBe(flown);
  });

  it("lets a flight in the air land when a reading misses the run that stands by more than before", async () => {
    let release: (() => void) | undefined;
    predictions = 0;
    given = [];
    stop = startLiveRun({
      readElsewhere: () => readElsewhere,
      onRun: (run) => given.push(run),
      watch: h.watch,
      paths: () => keplerSource,
      client: {
        predict: async (request) => {
          predictions += 1;
          /* The second flight stays in the air until the test lets it land. */
          if (predictions === 2)
            await new Promise<void>((resolve) => {
              release = resolve;
            });
          return predict(request.input, {
            paths: request.paths,
            batches: request.batches,
            maxTime: request.maxTime,
          });
        },
      },
    });
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const orbit = craft()["vessel.orbit"];
    const miss = (by: number, at: number) =>
      h.say(
        "vessel.flight",
        {
          ...FLIGHT,
          altitudeAslCentreOfMass: FLIGHT.altitudeAslCentreOfMass + by,
        },
        at,
      );
    miss(2, UT + 20);
    miss(900, UT + 40);
    h.say("vessel.orbit", { ...orbit, epoch: UT + 60 }, UT + 60);
    await vi.waitFor(() => expect(release).toBeDefined());
    /* The run that stands is the first one still, and each reading is further from it than the last. */
    miss(1_800, UT + 70);
    h.say("vessel.orbit", { ...orbit, epoch: UT + 80 }, UT + 80);
    miss(3_600, UT + 90);
    h.say("vessel.orbit", { ...orbit, epoch: UT + 100 }, UT + 100);
    await new Promise((r) => setTimeout(r, 30));
    expect(predictions).toBe(2);
    release?.();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT + 60));
  });

  it("flies again at the second orbit reading when the provider's first answer is an empty run", async () => {
    predictions = 0;
    given = [];
    stop = startLiveRun({
      readElsewhere: () => readElsewhere,
      onRun: (run) => given.push(run),
      watch: h.watch,
      paths: () => keplerSource,
      client: {
        predict: async (request) => {
          predictions += 1;
          const answer = await predict(request.input, {
            paths: request.paths,
            batches: request.batches,
            maxTime: request.maxTime,
          });
          if (!answer || predictions > 1) return answer;
          return {
            ...answer,
            runs: answer.runs.map((r) => ({ ...r, samples: [] })),
          };
        },
      },
    });
    hear();
    await vi.waitFor(() => expect(liveRunForReading()?.notKnown).toBeDefined());
    expect(liveRunNow()?.startUt).toBe(liveRunNow()?.endUt);
    const orbit = craft()["vessel.orbit"];
    h.say("vessel.orbit", { ...orbit, epoch: UT + 10 }, UT + 10);
    await vi.waitFor(() => expect(liveRunNow()?.notKnown).toBeUndefined());
    expect(liveRunNow()?.endUt).toBeGreaterThan(liveRunNow()?.startUt ?? 0);
    expect(predictions).toBe(2);
  });

  it("hands the run the craft's roll with a bank to the right positive, which is the wire's roll turned about", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    h.say("vessel.attitude", { heading: 90, pitch: 0, roll: 30 });
    h.say("vessel.control", control({ throttle: 0.5 }));
    await vi.waitFor(() => expect(lastInput?.start?.attitude?.roll).toBe(-30));
  });

  it("holds the craft's place and velocity about its body, and the cubic between samples keeps a circular orbit round", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const radius = 700_000;
    const speed = Math.sqrt(3.5316e12 / radius);
    for (const lead of [0, 3, 255, 600]) {
      const state = liveRunNow()?.stateAt(UT + lead);
      const [x, y, z] = state?.position ?? [Number.NaN, Number.NaN, Number.NaN];
      expect(Math.hypot(x, y, z)).toBeCloseTo(radius, -1);
      const [vx, vy, vz] = state?.velocity ?? [
        Number.NaN,
        Number.NaN,
        Number.NaN,
      ];
      expect(Math.hypot(vx, vy, vz)).toBeCloseTo(speed, 0);
    }
  });

  it("tells the screen that sends the run on of each run, with a rising generation", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    hear({ control: control({ throttle: 1 }) });
    await vi.waitFor(() =>
      expect(given.filter((r) => r?.notKnown === undefined)).toHaveLength(2),
    );
    const generations = given.flatMap((r) =>
      r ? [r.relayed().generation] : [],
    );
    expect(generations).toEqual([...generations].sort((a, b) => a - b));
    expect(new Set(generations).size).toBe(generations.length);
  });

  it("is read the same on a screen it is relayed to, after a trip through JSON, and is small enough to send", async () => {
    mount(() => ({
      label: "terrain",
      heights: async (_body, points) => points.map(() => 0),
    }));
    hear({ orbit: FALLING() });
    await vi.waitFor(() =>
      expect(liveRunNow()?.endReason).toBe("the craft reaches the ground"),
    );
    const flown = given.at(-1);
    if (!flown) throw new Error("no run was given");
    const sent = JSON.parse(JSON.stringify(flown.relayed()));
    const held = runFromRelay(sent);
    expect(held.endUt).toBe(flown.endUt);
    expect(held.endReason).toBe(flown.endReason);
    expect(held.gaps).toEqual(flown.gaps);
    for (const lead of [0, 15, 60, 95, 130]) {
      const at = flown.startUt + Math.min(lead, flown.endUt - flown.startUt);
      expect(held.stateAt(at)).toEqual(flown.stateAt(at));
      expect(held.spreadAt(at)).toEqual(flown.spreadAt(at));
    }
    expect(held.stateAt(flown.endUt + 1)).toBeUndefined();
    console.info(
      `relayed descent: ${sent.columns.t.length} samples, ${JSON.stringify(sent).length} bytes`,
    );
    expect(JSON.stringify(sent).length).toBeLessThan(380_000);
  });

  it("places the target against the craft from the provider's own path for it, in the craft's orbit frame", async () => {
    mount();
    hear({ target: targetOn(720_000) });
    await vi.waitFor(() => expect(liveRunNow()?.targetAt).toBeDefined());
    const run = liveRunNow();
    const near = run?.targetAt?.(UT + 1);
    /* Same phase, 20 km higher: straight above, none along the track, none off the plane. */
    expect(near?.id).toBe("target-1");
    expect(near?.orbitRelativePosition[0]).toBeCloseTo(20_000, -2);
    expect(Math.abs(near?.orbitRelativePosition[1] ?? 1e9)).toBeLessThan(500);
    expect(Math.abs(near?.orbitRelativePosition[2] ?? 1e9)).toBeLessThan(1);
    /* The higher craft is slower, so it falls behind along the track over time: not the straight line a closing velocity draws. */
    const later = run?.targetAt?.(UT + 900);
    expect(later?.orbitRelativePosition[1]).toBeLessThan(-10_000);
    expect(run?.targetNotKnown).toBeUndefined();
  });

  it("reads zero rate for a target in the craft's own orbit, because the frame turns with them", async () => {
    mount();
    hear({
      target: {
        ...targetOn(700_000),
        orbit: { ...targetOn(700_000).orbit, meanAnomalyAtEpoch: 0.05 },
      },
    });
    await vi.waitFor(() => expect(liveRunNow()?.targetAt).toBeDefined());
    const at = liveRunNow()?.targetAt?.(UT + 600);
    expect(
      Math.hypot(...(at?.orbitRelativePosition ?? [0, 0, 0])),
    ).toBeGreaterThan(30_000);
    for (const v of at?.orbitRelativeVelocity ?? [1e9])
      expect(Math.abs(v)).toBeLessThan(0.5);
  });

  it("states the target in the game's scene axes by the turn the game states, with the same range", async () => {
    mount();
    hear({
      target: { ...targetOn(720_000), sceneTurn: 0.4, sceneTurnsBelow: 70_000 },
    });
    await vi.waitFor(() => expect(liveRunNow()?.targetAt).toBeDefined());
    const at = liveRunNow()?.targetAt?.(UT + 300);
    expect(at?.relativePosition).toBeDefined();
    const range = (v: readonly number[] = [0, 0, 0]) =>
      Math.hypot(v[0], v[1], v[2]);
    expect(range(at?.relativePosition)).toBeCloseTo(
      range(at?.orbitRelativePosition),
      0,
    );
    /* Turning the game's axes by another angle turns the scene figure and nothing else. */
    stop();
    given = [];
    mount();
    hear({
      target: { ...targetOn(720_000), sceneTurn: 1.4, sceneTurnsBelow: 70_000 },
    });
    await vi.waitFor(() => expect(liveRunNow()?.targetAt).toBeDefined());
    const other = liveRunNow()?.targetAt?.(UT + 300);
    expect(other?.orbitRelativePosition[0]).toBeCloseTo(
      at?.orbitRelativePosition[0] ?? 0,
      3,
    );
    expect(other?.relativePosition).not.toEqual(at?.relativePosition);
  });

  it("states no scene axes when the game states none, only the orbit-frame figures", async () => {
    mount();
    hear({ target: targetOn(720_000) });
    await vi.waitFor(() => expect(liveRunNow()?.targetAt).toBeDefined());
    expect(liveRunNow()?.targetAt?.(UT + 10)?.relativePosition).toBeUndefined();
    expect(
      liveRunNow()?.targetAt?.(UT + 10)?.orbitRelativePosition,
    ).toBeDefined();
  });

  it("ends only the scene-axes figures where the craft crosses the height the scene axes turn with the body below, and goes on with the rest", async () => {
    mount(() => ({
      label: "terrain",
      heights: async (_b, p) => p.map(() => 0),
    }));
    hear({
      orbit: FALLING(),
      target: {
        ...targetOn(720_000),
        sceneTurn: 0.4,
        sceneTurnsBelow: 120_000,
      },
    });
    await vi.waitFor(() => expect(liveRunNow()?.targetEndReason).toBeDefined());
    const run = liveRunNow();
    expect(run?.targetEndReason).toMatch(
      /scene axes change meaning at .*km above the body/,
    );
    const late = run?.targetAt?.((run?.endUt ?? 0) - 1);
    /* The orbit-frame placement and the craft's own figures are in the run's own axes and do not change meaning there. */
    expect(late?.orbitRelativePosition).toBeDefined();
    expect(late?.relativePosition).toBeUndefined();
    expect(run?.stateAt((run?.endUt ?? 0) - 1)).toBeDefined();
    const early = run?.targetAt?.(UT + 1);
    expect(early?.relativePosition).toBeDefined();
    expect(early?.orbitRelativePosition).toBeDefined();
  });

  it("says why when the target's orbit is not read, and still flies the craft", async () => {
    mount();
    hear({ target: { ...targetOn(720_000), orbit: null } });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    expect(liveRunNow()?.targetNotKnown).toBe("the target's orbit is not read");
    expect(liveRunNow()?.targetAt).toBeUndefined();
    expect(liveRunNow()?.notKnown).toBeUndefined();
  });

  it("places a targeted body from the system's own bodies", async () => {
    mount();
    hear({
      target: {
        name: "Mun",
        kind: 1,
        bodyIndex: 2,
        vesselId: null,
        orbit: null,
      },
    });
    await vi.waitFor(() => expect(liveRunNow()?.targetAt).toBeDefined());
    const placed = liveRunNow()?.targetAt?.(UT + 1);
    expect(placed?.id).toBe("2");
    const range = Math.hypot(...(placed?.orbitRelativePosition ?? [0, 0, 0]));
    /* The Mun circles Kerbin at 12 000 km, the craft at 700 km: between 11 300 km and 12 700 km away. */
    expect(range).toBeGreaterThan(11_000_000);
    expect(range).toBeLessThan(13_000_000);
  });

  it("leaves the craft's own figures when the provider refuses the target", async () => {
    stop?.();
    predictions = 0;
    given = [];
    stop = startLiveRun({
      readElsewhere: () => readElsewhere,
      onRun: (run) => given.push(run),
      watch: h.watch,
      paths: () => ({
        ...keplerSource,
        paths: async (asks) =>
          asks.length > 0 && asks[0].toUt > UT + 1_000_000
            ? undefined
            : keplerSource.paths(asks),
      }),
      client: {
        predict: async (request) =>
          predict(request.input, {
            paths: request.paths,
            batches: 0,
            maxTime: request.maxTime,
          }),
      },
    });
    hear({ target: targetOn(720_000) });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    expect(liveRunNow()?.notKnown).toBeUndefined();
  });

  describe("with a science lab aboard", () => {
    /** The first part of the craft, by the id the parts Topic gives it. */
    const firstPart = (): string => {
      const parts = craft()["vessel.parts"];
      if (typeof parts === "object" && parts !== null && "parts" in parts) {
        const first = Array.isArray(parts.parts) ? parts.parts[0] : undefined;
        if (typeof first === "object" && first !== null && "id" in first)
          if (typeof first.id === "string") return first.id;
      }
      throw new Error("the craft has no part");
    };
    const lab = (over: Record<string, unknown> = {}) => ({
      partId: firstPart(),
      partName: "Mobile Processing Lab",
      dataStored: value("Mit", 100),
      dataStorage: value("Mit", 750),
      storedScience: value("science", 3),
      scienceCap: value("science", 500),
      /* A hundredth of a science a second for each Mit held, at five science a Mit. */
      scienceRatePerMit: value("science/day", 216),
      scienceYield: value("1", 5),
      producing: true,
      ...over,
    });

    beforeEach(() => registerLabModel());

    it("holds the lab's data and science in the run, draining the data in proportion to what is left", async () => {
      mount();
      h.say("science.lab", [lab()]);
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const id = lab().partId;
      expect(liveRunNow()?.storeAt?.(UT, labDataStore(id))).toBeCloseTo(100, 6);
      /* A fifth of a Mit a second from 100 is a share of 0.002 a second, so a thousand seconds on a lab holds about e^-2 of its data, to within the coast's ten-second steps. */
      const data = liveRunNow()?.storeAt?.(UT + 1_000, labDataStore(id)) ?? 0;
      expect(data / (100 * Math.exp(-2))).toBeCloseTo(1, 1);
      const science =
        liveRunNow()?.storeAt?.(UT + 1_000, labScienceStore(id)) ?? 0;
      /* Each Mit drained makes five science, whatever the steps. */
      expect(science).toBeCloseTo(3 + 5 * (100 - data), 6);
    });

    it("is read the same on a screen the run is relayed to", async () => {
      mount();
      h.say("science.lab", [lab()]);
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = given.at(-1);
      if (!flown) throw new Error("no run was given");
      const held = runFromRelay(JSON.parse(JSON.stringify(flown.relayed())));
      const id = labScienceStore(lab().partId);
      for (const lead of [0, 15, 400, 1_000]) {
        expect(held.storeAt?.(UT + lead, id)).toBe(
          flown.storeAt?.(UT + lead, id),
        );
      }
    });

    it("holds no store for a lab that is not producing", async () => {
      mount();
      h.say("science.lab", [lab({ producing: false })]);
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      expect(
        liveRunNow()?.storeAt?.(UT, labDataStore(lab().partId)),
      ).toBeUndefined();
    });

    it("does not fly again for a reading of the lab that is what the run says", async () => {
      mount();
      h.say("science.lab", [lab()]);
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      const id = lab().partId;
      const modelled = liveRunNow()?.storeAt?.(UT + 100, labDataStore(id)) ?? 0;
      h.say(
        "science.lab",
        [lab({ dataStored: value("Mit", modelled) })],
        UT + 100,
      );
      await new Promise((r) => setTimeout(r, 50));
      expect(predictions).toBe(flown);
    });

    it("keeps the run while the lab's stored science is read as the run has it, and flies it once when the science is taken", async () => {
      /* The lab's data as the run has it, so only the science is ever off the run. */
      const held = (science: number, at: number) =>
        h.say(
          "science.lab",
          [
            lab({
              storedScience: value("science", science),
              dataStored: value(
                "Mit",
                liveRunNow()?.storeAt?.(at, labDataStore(lab().partId)) ?? 100,
              ),
            }),
          ],
          at,
        );
      mount();
      held(50, UT);
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      const store = labScienceStore(lab().partId);
      for (let at = UT + 10; at <= UT + 100; at += 10) {
        const modelled = liveRunNow()?.storeAt?.(at, store);
        if (modelled === undefined) throw new Error("no science in the run");
        held(modelled, at);
        hear({}, at);
        await new Promise((r) => setTimeout(r, 5));
      }
      await new Promise((r) => setTimeout(r, 30));
      expect(predictions).toBe(flown);

      /* The science is sent home, which shows on no part and no switch: only as the amount. */
      held(0, UT + 110);
      hear({}, UT + 110);
      await vi.waitFor(() => expect(predictions).toBe(flown + 1));
      /* From the newest orbit reading, which is the one before the lab's. */
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT + 100));
      expect(liveRunNow()?.storeAt?.(UT + 100, store)).toBeCloseTo(0, 6);
      held(liveRunNow()?.storeAt?.(UT + 120, store) ?? Number.NaN, UT + 120);
      hear({}, UT + 120);
      await new Promise((r) => setTimeout(r, 30));
      expect(predictions).toBe(flown + 1);
    });

    it("flies again when more data arrives in the lab than the run held", async () => {
      mount();
      h.say("science.lab", [lab()]);
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      const id = lab().partId;
      const modelled = liveRunNow()?.storeAt?.(UT + 100, labDataStore(id)) ?? 0;
      /* The first reading of the lab at a lead time only records the miss, as for any figure, so it is read twice. */
      const reading = (held: number, at: number) =>
        h.say("science.lab", [lab({ dataStored: value("Mit", held) })], at);
      reading(modelled, UT + 50);
      reading(modelled + 200, UT + 100);
      hear({}, UT + 100);
      await vi.waitFor(() => expect(predictions).toBeGreaterThan(flown));
    });
  });

  describe("the delay along the route home", () => {
    const SPEED = 299_792_458;
    /** The craft the fixture flies, as the contact plan names it. */
    const own = () => "vessel:fixture";
    const plan = (windows: { openUt?: number; closeUt?: number }[]) => ({
      horizonUt: value("ut", UT + 100_000),
      pairs: [
        {
          a: own(),
          b: "ground:KSC",
          horizonUt: value("ut", UT + 100_000),
          windows: windows.map((w) => ({
            openUt: w.openUt === undefined ? null : value("ut", w.openUt),
            closeUt: w.closeUt === undefined ? null : value("ut", w.closeUt),
          })),
          retargetWindows: [],
          lowConfidence: false,
        },
      ],
    });
    const hearComms = (
      over: { speed?: number | null; windows?: { openUt?: number }[] } = {},
    ) => {
      h.say("comms.groundStations", {
        stations: [
          {
            id: "KSC",
            name: "KSC",
            bodyName: "Kerbin",
            latitude: 0,
            longitude: 0,
            altitude: 0,
          },
        ],
      });
      h.say("comms.occlusion", {
        modelId: "m",
        modelName: "m",
        bodies: [],
        ...("speed" in over ? { signalSpeedMetersPerSecond: over.speed } : {}),
      });
      h.say("comms.contacts", plan(over.windows ?? [{}]));
    };

    it("is the route's length over the speed signals travel at, from the plan and the provider's places", async () => {
      mount();
      hearComms({ speed: SPEED });
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.delayAt).toBeDefined());
      const at = liveRunNow()?.delayAt?.(UT + 600);
      expect(at).toMatchObject({ route: [own(), "ground:KSC"] });
      if (!at || !("oneWaySeconds" in at)) throw new Error("not a delay");
      /* The craft is 100 km up and the station is on the surface: nearest 100 km, farthest across the body. */
      expect(at.oneWaySeconds).toBeGreaterThan(100_000 / SPEED);
      expect(at.oneWaySeconds).toBeLessThan(1_400_000 / SPEED);
    });

    it("is worked out where the page gives somewhere to, with the same answer", async () => {
      const sweeper = inThreadContactSweeper();
      let passes = 0;
      mount(undefined, undefined, {
        delay: (ask) => {
          passes += 1;
          return sweeper.delay(ask);
        },
      });
      hearComms({ speed: SPEED });
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.delayAt).toBeDefined());
      const away = liveRunNow()?.delayAt?.(UT + 600);
      expect(passes).toBeGreaterThan(0);
      stop();

      mount();
      hearComms({ speed: SPEED });
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.delayAt).toBeDefined());
      const here = liveRunNow()?.delayAt?.(UT + 600);
      expect(here).toMatchObject({ route: [own(), "ground:KSC"] });
      expect(away).toEqual(here);
    });

    it("is not known, with no sentence, when the speed signals travel at is not read", async () => {
      mount();
      hearComms();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.delayAt).toBeDefined());
      expect(liveRunNow()?.delayAt?.(UT + 600)).toEqual({
        notKnown: "",
      });
    });

    it("is zero seconds, stated, when signals are not delayed", async () => {
      mount();
      hearComms({ speed: null });
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.delayAt).toBeDefined());
      expect(liveRunNow()?.delayAt?.(UT + 600)).toMatchObject({
        oneWaySeconds: 0,
      });
    });

    it("works the delay again when the plan changes, without flying the craft again", async () => {
      mount();
      hearComms({ speed: SPEED });
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.delayAt).toBeDefined());
      const flights = predictions;
      const before = liveRunNow();
      h.say("comms.contacts", plan([{ openUt: UT + 100_000 }]));
      await vi.waitFor(() => expect(liveRunNow()).not.toBe(before));
      expect(liveRunNow()?.delayAt?.(UT + 600)).toEqual({ noRoute: true });
      expect(predictions).toBe(flights);
      /* The craft's own figures are the same run's. */
      expect(liveRunNow()?.stateAt(UT + 600)).toEqual(
        before?.stateAt(UT + 600),
      );
    });

    describe("with a comms model that states link strengths", () => {
      afterEach(() => clearCommsModels());

      const twoStations = (pairs: ReturnType<typeof plan>["pairs"]) => ({
        horizonUt: value("ut", UT + 100_000),
        pairs,
      });

      it("routes by the greatest product of strengths, to the farther station the model rates higher", async () => {
        registerCommsModel({
          id: "stub",
          module: { url: "stub:model", export: "model" },
          deps: ["comms.occlusion"],
          data: () => ({ value: {} }),
        });
        const strengths: Record<string, number> = {
          "ground:KSC": 0.1,
          "ground:Woomera": 0.9,
        };
        mount(undefined, async () => ({
          model: {
            id: "stub",
            configure: () => ({
              linkAt: (_from: CommsEnd, to: CommsEnd) => ({
                known: true,
                connected: true,
                rateBitsPerSecond: 1,
                strength: strengths[to.id] ?? null,
              }),
            }),
          },
        }));
        h.say("comms.groundStations", {
          stations: [
            {
              id: "KSC",
              name: "KSC",
              bodyName: "Kerbin",
              latitude: 0,
              longitude: 0,
              altitude: 0,
            },
            {
              id: "Woomera",
              name: "Woomera",
              bodyName: "Kerbin",
              latitude: 0,
              longitude: 180,
              altitude: 0,
            },
          ],
        });
        h.say("comms.occlusion", {
          modelId: "m",
          modelName: "m",
          bodies: [],
          signalSpeedMetersPerSecond: SPEED,
        });
        const open = plan([{}]).pairs[0];
        h.say(
          "comms.contacts",
          twoStations([open, { ...open, b: "ground:Woomera" }]),
        );
        hear();
        await vi.waitFor(() => {
          const at = liveRunNow()?.delayAt?.(UT + 600);
          expect(at).toMatchObject({
            route: [own(), "ground:Woomera"],
            gaps: [],
          });
        });
      });
    });

    it("is relayed with the run and read the same on the screen it is sent to", async () => {
      mount();
      hearComms({ speed: SPEED });
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.delayAt).toBeDefined());
      const run = given.at(-1);
      if (!run) throw new Error("no run");
      const over = runFromRelay(JSON.parse(JSON.stringify(run.relayed())));
      expect(over.delayAt?.(UT + 600)).toEqual(run.delayAt?.(UT + 600));
    });
  });

  it("asks the provider nothing over a minute of readings that miss the run by less than a metre, with a station reading it", async () => {
    let asks = 0;
    const counting = {
      ...keplerSource,
      paths: (...args: Parameters<typeof keplerSource.paths>) => {
        asks += 1;
        return keplerSource.paths(...args);
      },
      bodies: (...args: Parameters<typeof keplerSource.bodies>) => {
        asks += 1;
        return keplerSource.bodies(...args);
      },
    };
    stop = startLiveRun({
      readElsewhere: () => true,
      watch: h.watch,
      paths: () => counting,
      client: {
        predict: async (request) =>
          predict(request.input, {
            paths: request.paths,
            batches: request.batches,
            maxTime: request.maxTime,
          }),
      },
    });
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = asks;
    expect(flown).toBeGreaterThan(0);
    const orbit = craft()["vessel.orbit"] as Record<string, number>;
    const rate = Math.sqrt(orbit.mu / orbit.sma ** 3);
    /* A craft coasting as the game reads it in physics: each reading off by centimetres, a different way each second. */
    const jitter = (s: number, by: number) => 1 + Math.sin(s * 7.3 + by) * 1e-6;
    for (let s = 1; s <= 60; s++) {
      const at = UT + s;
      const state = liveRunNow()?.stateAt(at);
      if (!state) throw new Error(`the run does not cover ${at}`);
      const height = state.altitudeAsl * jitter(s, 0);
      h.say(
        "vessel.flight",
        {
          ...FLIGHT,
          altitudeAsl: height,
          altitudeAslCentreOfMass: height,
          altitudeTerrain: height,
          orbitalSpeed: state.orbitalSpeed * jitter(s, 1),
        },
        at,
      );
      h.say(
        "vessel.orbit",
        {
          ...orbit,
          sma: orbit.sma * jitter(s, 2),
          epoch: at,
          meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + rate * s,
        },
        at,
      );
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(asks - flown).toBe(0);
  });

  it("predicts the charge running out in the body's shadow for a craft whose panels make more than it draws in sunlight", async () => {
    mount();
    hear({
      craft: poweredCraft([
        powerRow("light", -4, false),
        powerRow("solarPanel", 5, true),
      ]),
    });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const run = liveRunNow();
    expect(run?.notKnown).toBeUndefined();
    const out = run?.events?.find((e) => e.condition === "out-of-power");
    expect(out).toMatchObject({ kind: "condition", text: "Out of power" });
    if (!out) throw new Error("no out-of-power event");
    /* In sunlight the store stays full, since the panels make more than the light draws. */
    expect(run?.storeAt?.(UT + 1, "ElectricCharge")).toBe(10);
    expect(run?.storeAt?.(out.ut - 30, "ElectricCharge")).toBe(10);
    /* It empties two and a half seconds into the shadow, at four units a second from ten, on a series kept to the second. */
    const falling = run?.storeAt?.(out.ut - 1.25, "ElectricCharge");
    expect(falling).toBeGreaterThan(0);
    expect(falling).toBeLessThan(10);
    expect(run?.storeAt?.(out.ut + 5, "ElectricCharge")).toBe(0);
    expect(out.ut).toBeGreaterThan(UT + 60);
    expect(out.ut).toBeLessThan(run?.endUt ?? 0);
    /* The light comes back before the orbit is round, and the event says so. */
    const back = run?.events?.find(
      (e) => e.kind === "condition" && e.ut > out.ut,
    );
    expect(back).toMatchObject({ text: "Power restored" });
    expect(back?.condition).toBeUndefined();
  });

  it("moves the time the charge runs out with the readings of the charge, to within seconds of when it does", async () => {
    /* When the fixture's orbit enters the body's shadow, from a craft that only falls there: ten units at four a second. */
    mount();
    hear({
      craft: poweredCraft([
        powerRow("light", -4, false),
        powerRow("solarPanel", 5, true),
      ]),
    });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const dark = liveRunNow()?.events?.find(
      (e) => e.condition === "out-of-power",
    );
    if (!dark) throw new Error("no shadow on the fixture's orbit");
    const shadowAt = dark.ut - 2.5;
    stop();
    setLiveRun(undefined);
    h = hub();

    /*
     * A craft whose model draws more than the game does: 0.2 a second against
     * panels making 0.075 in sunlight, where the game takes 0.067 a second in
     * sunlight and 0.185 in shadow, with 37.5 of 150 units left as the shadow
     * begins. The readings start four and a half minutes before the shadow.
     */
    const SUNLIT = 0.067;
    const SHADED = 0.185;
    const AT_SHADOW = 37.5;
    const from = Math.max(UT, Math.ceil(shadowAt - 270));
    const emptyAt = shadowAt + AT_SHADOW / SHADED;
    const stored = (ut: number) =>
      ut <= shadowAt
        ? AT_SHADOW + SUNLIT * (shadowAt - ut)
        : Math.max(0, AT_SHADOW - SHADED * (ut - shadowAt));
    const rows = [
      powerRow("light", -0.2, false),
      powerRow("solarPanel", 0.075, true),
    ];
    const orbit = craft()["vessel.orbit"] as Record<string, number>;
    const rate = Math.sqrt(orbit.mu / orbit.sma ** 3);
    const orbitAt = (ut: number) => ({
      ...orbit,
      epoch: ut,
      meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + rate * (ut - UT),
    });
    const outNow = () =>
      liveRunNow()?.events?.find((e) => e.condition === "out-of-power")?.ut;

    mount();
    hear(
      { craft: poweredCraft(rows, stored(from), 150), orbit: orbitAt(from) },
      from,
    );
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(from));
    const first = outNow();
    if (first === undefined) throw new Error("no out-of-power event");
    /* The model alone has the charge gone well before it is. */
    expect(emptyAt - first).toBeGreaterThan(60);

    const flown = predictions;
    let readings = 0;
    const seen = new Set<number>([first]);
    for (let at = from + 2; stored(at) > 0; at += 2) {
      readings++;
      const before = predictions;
      h.say("vessel.orbit", orbitAt(at), at);
      h.say(
        "vessel.parts",
        poweredCraft(rows, stored(at), 150)["vessel.parts"],
        at,
      );
      await new Promise((r) => setTimeout(r, 5));
      if (predictions > before)
        await vi.waitFor(() =>
          expect(liveRunNow()?.startUt).toBeGreaterThan(at - 2),
        );
      const run = liveRunNow();
      const out = outNow();
      if (out === undefined) throw new Error(`no out-of-power event at ${at}`);
      seen.add(out);
      /* The run never has the store empty while the reading has charge in it. */
      if (stored(at) > 1)
        expect(run?.storeAt?.(at, "ElectricCharge")).toBeGreaterThan(0);
      /* What is left of the miss is the model's own rate over the charge that remains, so it closes as the store empties. */
      if (emptyAt - at < 90) expect(Math.abs(out - emptyAt)).toBeLessThan(12);
      if (emptyAt - at < 30) expect(Math.abs(out - emptyAt)).toBeLessThan(6);
    }
    expect(seen.size).toBeGreaterThan(5);
    /* Flown again as the readings part from the run, and far from once per reading. */
    expect(predictions - flown).toBeGreaterThan(5);
    expect(predictions - flown).toBeLessThan(readings / 3);
  }, 60_000);

  it("keeps the run while a store's readings lie between its lowest and highest paths, and flies it once when one leaves them", async () => {
    /*
     * A craft whose light draws 0.2 units a second, with a model that states a
     * further draw it cannot read as between 0.1 a second made and 0.1 drawn,
     * where the game drains the craft at 0.15 a second: every reading is
     * inside what the run gives, though it parts from the middle path by more
     * than the fixed share of the capacity within 15 seconds.
     */
    const rows = [powerRow("light", -0.2, false)];
    const wire = poweredCraft(rows, 140, 150);
    const core = wire["vessel.parts"].parts[0].id;
    const draw = (perSecond: number) => ({
      id: "test.draw",
      resources: [{ partId: core, resource: "ElectricCharge", perSecond }],
    });
    clearPredictionModels();
    registerPredictionModel({
      id: "test.draw",
      deps: [],
      build: () => ({
        ...draw(0),
        bounds: { least: draw(0.1), most: draw(-0.1) },
      }),
    });
    try {
      const orbit = craft()["vessel.orbit"] as Record<string, number>;
      const rate = Math.sqrt(orbit.mu / orbit.sma ** 3);
      const reading = (at: number, charge: number) => {
        h.say(
          "vessel.orbit",
          {
            ...orbit,
            epoch: at,
            meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + rate * (at - UT),
          },
          at,
        );
        h.say(
          "vessel.parts",
          poweredCraft(rows, charge, 150)["vessel.parts"],
          at,
        );
      };
      mount();
      hear({ craft: wire });
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      for (let at = UT + 2; at <= UT + 120; at += 2) {
        reading(at, 140 - 0.15 * (at - UT));
        await new Promise((r) => setTimeout(r, 2));
      }
      await new Promise((r) => setTimeout(r, 30));
      expect(predictions).toBe(flown);

      /* A reading the highest draw does not reach flies the run from it, once. */
      reading(UT + 122, 140 - 0.5 * 122);
      await vi.waitFor(() => expect(predictions).toBe(flown + 1));
      await vi.waitFor(() =>
        expect(liveRunNow()?.startUt).toBeGreaterThan(UT + 120),
      );
      reading(UT + 124, 140 - 0.5 * 122 - 0.15 * 2);
      await new Promise((r) => setTimeout(r, 30));
      expect(predictions).toBe(flown + 1);
    } finally {
      clearPredictionModels();
    }
  }, 30_000);

  it.each([
    ["a store of its own", {}],
    ["a store its model names", { store: "_built" }],
  ])(
    "keeps the run while a level that builds, held in %s, is read as the run has it, and flies it once when the level is read elsewhere",
    async (_held, named) => {
      /*
       * A condition that always holds, whose consequence arrives after 1000
       * seconds and writes what has built to a store sized to the arrival. The
       * level read climbs by a hundredth every ten seconds, as the run has it.
       */
      clearPredictionModels();
      registerPredictionModel({
        id: "test.level",
        deps: ["test.level"],
        build: (topics: Record<string, unknown>) => {
          const level = topics["test.level"];
          if (typeof level !== "number") return undefined;
          return {
            id: "test.level",
            stores: [{ resource: "_built", capacity: 1000 }],
            conditions: [
              {
                id: "stress",
                resource: "_stress",
                atOrBelow: 1e18,
                effects: [],
                followedBy: {
                  afterSeconds: 1000,
                  startsAt: level,
                  ...named,
                  mark: "Stress",
                },
              },
            ],
          };
        },
      } as never);
      try {
        const orbit = craft()["vessel.orbit"] as Record<string, number>;
        const rate = Math.sqrt(orbit.mu / orbit.sma ** 3);
        const reading = (at: number, level: number) => {
          h.say(
            "vessel.orbit",
            {
              ...orbit,
              epoch: at,
              meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + rate * (at - UT),
            },
            at,
          );
          h.say("test.level", level, at);
        };
        mount();
        h.say("test.level", 0.1);
        hear();
        await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
        await new Promise((r) => setTimeout(r, 30));
        const flown = predictions;
        for (let at = UT + 2; at <= UT + 120; at += 2) {
          reading(at, 0.1 + (at - UT) / 1000);
          await new Promise((r) => setTimeout(r, 2));
        }
        await new Promise((r) => setTimeout(r, 30));
        expect(predictions).toBe(flown);

        /* A level the run does not reach flies the run from it, once. */
        reading(UT + 122, 0.6);
        await vi.waitFor(() => expect(predictions).toBe(flown + 1));
        await vi.waitFor(() =>
          expect(liveRunNow()?.startUt).toBeGreaterThan(UT + 120),
        );
        reading(UT + 124, 0.602);
        await new Promise((r) => setTimeout(r, 30));
        expect(predictions).toBe(flown + 1);
      } finally {
        clearPredictionModels();
      }
    },
    30_000,
  );

  it("drains a crewed craft in shadow at the game's rate once its life-support model states the craft's thermal figures", async () => {
    /*
     * The draws of a crewed craft read in Kerbin's shadow with its lights on,
     * where the game took 0.169 units a second: 0.0234 of standing draw, 0.0252
     * of scrubber, 0.06 of lights, and climate control at 0.000467 a second for
     * each kelvin its surroundings are outside the survival band. The craft's
     * own temperature also needs the star's output and the body's heat figures,
     * which the game sends on the tracking station's bodies.
     */
    const environment = {
      survivalTemperature: 295,
      homeBody: "Kerbin",
      starFlux: 1360,
      starFluxDistance: 13_599_840_256,
      backgroundFlux: 3.14e-6,
      stefanBoltzmann: 5.670373e-8,
      bodies: {
        Kerbin: {
          albedo: 0.35,
          atmosphereDepth: 70_000,
          bodyFlux: 263.4580838335419,
        },
      },
    };
    const thermal = {
      solarCrossSection: 4.583563648744162,
      bodyCrossSection: 5.2586324816400865,
      surfaceArea: 71.33703637123108,
      emissivity: 0.5277157601732568,
    };
    const wire = poweredCraft(
      [powerRow("light", -0.04, false), powerRow("light", -0.02, false)],
      140,
      150,
    );
    const core = wire["vessel.parts"].parts[0].id;
    const shadowDrain = async (withFigures: boolean) => {
      clearPredictionModels();
      registerPredictionModel({
        id: "test.supplies",
        deps: [],
        build: () => ({
          id: "test.supplies",
          environment: withFigures
            ? { ...environment, craft: thermal }
            : environment,
          resources: [
            { partId: core, resource: "ElectricCharge", perSecond: -0.0486 },
          ],
          processes: [
            {
              partId: core,
              inputs: { ElectricCharge: 0.00046692067421972753 },
              outputs: {},
              factors: [
                { kind: "temperature-difference", survival: 295, range: 5 },
              ],
            },
          ],
        }),
      });
      setLiveRun(undefined);
      h = hub();
      mount();
      hear({ craft: wire, bodies: heated() });
      await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
      const held = (ut: number) =>
        liveRunNow()?.storeAt?.(ut, "ElectricCharge") ?? Number.NaN;
      /* A stretch well inside the fixture orbit's shadow, which begins 668 seconds in. */
      const drain = (held(UT + 720) - held(UT + 820)) / 100;
      stop();
      return drain;
    };
    try {
      const plain = await shadowDrain(false);
      const shaped = await shadowDrain(true);
      expect(plain).toBeGreaterThan(0.12);
      expect(plain).toBeLessThan(0.13);
      expect(shaped).toBeGreaterThan(0.165);
      expect(shaped).toBeLessThan(0.177);
    } finally {
      clearPredictionModels();
    }
  });

  it("says when a store that is filling holds all it can", async () => {
    mount();
    hear({
      craft: poweredCraft(
        [powerRow("light", -4, false), powerRow("solarPanel", 5, true)],
        4,
      ),
    });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const full = liveRunNow()?.events?.find((e) => e.kind === "resource-full");
    expect(full?.resource).toBe("ElectricCharge");
    if (!full) throw new Error("no resource-full event");
    const held = (ut: number) => liveRunNow()?.storeAt?.(ut, "ElectricCharge");
    expect(held(UT)).toBe(4);
    expect(held(full.ut)).toBe(10);
    expect(held(full.ut - 2)).toBeLessThan(10);
    /* Six units short at no more than one unit a second, the panel's five less the light's four. */
    expect(full.ut).toBeGreaterThanOrEqual(UT + 6);
    expect(full.ut).toBeLessThan(UT + 30);
  });

  it("says when a store that is draining holds none", async () => {
    mount();
    hear({ craft: poweredCraft([powerRow("command", -4, false)]) });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const empty = liveRunNow()?.events?.find(
      (e) => e.kind === "resource-empty",
    );
    expect(empty?.resource).toBe("ElectricCharge");
    if (!empty) throw new Error("no resource-empty event");
    const held = (ut: number) => liveRunNow()?.storeAt?.(ut, "ElectricCharge");
    expect(held(empty.ut)).toBe(0);
    expect(held(empty.ut - 1)).toBeGreaterThan(0);
    expect(empty.ut).toBeCloseTo(UT + 2.5, 0);
  });

  it("holds no attitude and takes no steering once the charge is gone", async () => {
    mount();
    hear({
      craft: poweredCraft([powerRow("command", -4, false)]),
    });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const out = liveRunNow()?.events?.find(
      (e) => e.condition === "out-of-power",
    );
    expect(out?.ut).toBeCloseTo(UT + 2.5, 0);
    const refused = lastInput?.models?.flatMap((m) => m.conditions ?? []);
    expect(refused?.flatMap((c) => c.effects)).toEqual(
      expect.arrayContaining(["no-sas", "no-control"]),
    );
  });

  it("gives the store nothing when it is stopped", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    stop();
    expect(liveRunNow()).toBeUndefined();
  });
});

void value;

describe("a flight from a stated state", () => {
  /** The craft as the controller hears it, typed as the stream hands it over. */
  const stated = (over: { control?: unknown } = {}): HeardState => {
    const wire = craft();
    const typed = <Payload>(topic: TopicId, payload: unknown): Payload => {
      if (typeof payload !== "object" || payload === null)
        throw new Error(`the fixture has no ${topic}`);
      return wrapTopicPayload<Payload>(topic, payload as WireOf<Payload>);
    };
    return {
      orbit: typed("vessel.orbit", wire["vessel.orbit"]),
      orbitAt: UT,
      flight: typed("vessel.flight", {
        ...FLIGHT,
        altitudeTerrain: FLIGHT.altitudeAsl,
      }),
      parts: typed("vessel.parts", wire["vessel.parts"]),
      model: typed("vessel.flightModel", wire["vessel.flightModel"]),
      structure: typed("vessel.structure", wire["vessel.structure"]),
      identity: typed("vessel.identity", wire["vessel.identity"]),
      bodies: typed("trackingStation.bodies", bodies()),
      control: typed("vessel.control", over.control ?? control()),
      attitude: typed("vessel.attitude", { heading: 90, pitch: 0, roll: 0 }),
      pending: [],
      stages: typed("dv.stages", [{ stage: 0, burnTime: 60 }]),
    };
  };

  let models: ReturnType<typeof watchModels>;
  beforeEach(() => {
    models = watchModels(h.watch, [], () => {});
    models.start();
  });
  afterEach(() => models.stop());

  const using = (): FlyWith => ({
    client: {
      predict: async (request) =>
        predict(request.input, {
          paths: request.paths,
          batches: request.batches,
          maxTime: request.maxTime,
        }),
    },
    paths: keplerSource,
    models: models.build(),
    aeroOf: (aerodynamics) => models.aero(aerodynamics, undefined),
    bodyPlaces: heldBodyPlaces(),
    stale: () => false,
  });

  const flownOf = (answer: Awaited<ReturnType<typeof flyFrom>>) => {
    if (!answer || "notKnown" in answer)
      throw new Error(`no run: ${answer?.notKnown}`);
    return liveRunOf({
      ...answer.made,
      envelope: new ResidualEnvelope(),
      generation: 1,
    });
  };

  it("is the live run, flown from the readings the live run was flown from", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const live = liveRunNow();
    const run = flownOf(await flyFrom(stated(), {}, using()));
    expect(run.endUt).toBe(live?.endUt);
    expect(run.endReason).toBe(live?.endReason);
    for (const at of [UT, UT + 300, UT + 1200, (live?.endUt ?? UT) - 1])
      expect(run.stateAt(at)).toEqual(live?.stateAt(at));
  });

  it("flies to the time it is asked to reach", async () => {
    const run = flownOf(await flyFrom(stated(), { until: UT + 900 }, using()));
    expect(run.endUt).toBeCloseTo(UT + 900, 3);
    expect(run.stateAt(UT + 600)?.altitudeAsl).toBeCloseTo(
      700_000 - KERBIN_RADIUS,
      -2,
    );
  });

  it("is drawn to the time it is asked to reach, not held at its last sample before it", async () => {
    const whole = flownOf(await flyFrom(stated(), {}, using()));
    const run = flownOf(await flyFrom(stated(), { until: UT + 472 }, using()));
    expect(run.endUt).toBeCloseTo(UT + 472, 3);
    expect(run.stateAt(UT + 473)).toBeUndefined();
    /* On a circular orbit only the place shows a held sample: the craft moves over two kilometres a second. */
    for (const at of [UT + 430, UT + 460, UT + 472]) {
      const here = run.stateAt(at)?.position;
      const there = whole.stateAt(at)?.position;
      if (!here || !there) throw new Error(`no place at ${at - UT}`);
      expect(Math.hypot(...here.map((v, k) => v - there[k]))).toBeLessThan(1);
    }
  });

  it("is not known while a pilot steers by hand, unless the controls are taken as released, when the craft coasts", async () => {
    const steered = stated({ control: control({ flyByWire: true }) });
    expect(await flyFrom(steered, {}, using())).toEqual({
      notKnown: "a fly-by-wire override is steering the craft",
      baseUt: UT,
    });
    const run = flownOf(
      await flyFrom(steered, { unknownControls: "released" }, using()),
    );
    const coasting = flownOf(await flyFrom(stated(), {}, using()));
    expect(run.stateAt(UT + 600)?.altitudeAsl).toBeCloseTo(
      coasting.stateAt(UT + 600)?.altitudeAsl ?? 0,
      0,
    );
  });
});
