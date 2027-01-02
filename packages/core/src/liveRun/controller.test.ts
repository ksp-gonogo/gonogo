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
  noteLiveRunAskedPast,
  setLiveRun,
  spanRunFor,
  stateAtEpoch,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PullingBodies } from "../../../prediction/src/test/pullingBodies";
import { editorWire } from "../planning/editorFixture";
import { flightWire } from "../planning/flightFixture";
import { watchModels } from "../planning/planningRun";
import { inThreadContactSweeper } from "../test/helpers";
import coastTwoTurns from "./__fixtures__/coast-two-turns.json";
import recordedFlights from "./__fixtures__/recorded-flights.json";
import recordedFlight from "./__fixtures__/reentry-blackout.json";
import x100Blackout from "./__fixtures__/x100-blackout.json";
import { heldBodyPlaces } from "./bodyPlaces";
import { type LiveRunContext, startLiveRun } from "./controller";
import { ResidualEnvelope } from "./envelope";
import { type FlyWith, flyFrom, type HeardState } from "./flyFrom";
import { registerLabModel } from "./labModel";
import { reasons } from "./reasons";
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
let newTimeline: () => void;

/** Whether the worker stands in for the real client's rule that a newer prediction cancels the one in flight. */
let superseding = false;

/** The milliseconds the worker takes over each prediction beyond its own, as a slower machine does. */
let late = 0;

/** How many predictions the workers have been sent and have not yet answered or been made to hold. */
let air = { flights: 0 };

/** While defined, each prediction waits here once it is sent, until the test lands it. */
let holding: (() => void)[] | undefined;

/**
 * Resolves once every prediction sent has landed, or waits to be landed by
 * the test, and what its landing set off has run: a flight that lands may
 * start another, so the workers are idle for two turns of the event loop
 * running before it resolves. However slow the machine, the controller is
 * then where it would be had each prediction taken no time at all.
 */
async function landed() {
  for (let idle = 0; idle < 2; ) {
    await new Promise((r) => setTimeout(r, 0));
    idle = air.flights === 0 ? idle + 1 : 0;
  }
}

/** Says a reading, and only then lands the predictions that were waiting to land, as a worker does that takes longer than the readings are apart. */
function heardBeforeLanding(say: () => void) {
  const waiting = holding?.splice(0) ?? [];
  say();
  for (const land of waiting) land();
}

/** Lands every prediction that waits to be landed, and holds none after. */
function landAll() {
  const waiting = holding ?? [];
  holding = undefined;
  for (const land of waiting) land();
}

/** Waits for `check` to pass, for as long as a slow machine may take over the predictions it waits on. */
const until = <T>(check: () => T | Promise<T>) =>
  vi.waitFor(check, { timeout: 30_000, interval: 5 });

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
      /* A flight a test leaves in the air comes down during the next, and is counted with its own. */
      const mine = air;
      mine.flights += 1;
      try {
        if (superseding) await new Promise((r) => setTimeout(r, 20));
        if (late > 0) await new Promise((r) => setTimeout(r, late));
      } finally {
        mine.flights -= 1;
      }
      if (holding) await new Promise<void>((land) => holding?.push(land));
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
    onNewTimeline: (listener) => {
      newTimeline = listener;
      return () => {};
    },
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
        ratedDistance: 13_599_840_256,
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

/** The craft with a parachute on its first part, which `stage` arms. */
function chutedCraft(stage: number) {
  const wire = craft();
  const copy: {
    "vessel.parts": { parts: { id: string; inverseStage: number }[] };
    "vessel.flightModel": {
      parts: { id: string; dragCube?: unknown; parachute?: unknown }[];
    };
  } = JSON.parse(JSON.stringify(wire));
  const core = copy["vessel.parts"].parts[0];
  core.inverseStage = stage;
  for (const part of copy["vessel.flightModel"].parts)
    if (part.id === core.id)
      part.parachute = {
        minAirPressureToOpen: 0.04,
        deployAltitude: 1000,
        semiDeployed: part.dragCube,
        deployed: part.dragCube,
      };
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
  /* A later reading of the flight is of the craft where the run that stands has it, as the game's own would be. */
  const along = at === UT ? undefined : liveRunNow()?.stateAt(at);
  const flight = along
    ? {
        ...FLIGHT,
        altitudeAsl: along.altitudeAsl,
        altitudeAslCentreOfMass: along.altitudeAsl,
        orbitalSpeed: along.orbitalSpeed,
      }
    : FLIGHT;
  h.say(
    "vessel.flight",
    over.flight ??
      (over.terrain === false
        ? flight
        : { ...flight, altitudeTerrain: flight.altitudeAsl }),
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
  newTimeline = () => {};
  superseding = false;
  late = 0;
  air = { flights: 0 };
  holding = undefined;
});

afterEach(() => {
  stop?.();
});

describe("the live run's controller", () => {
  /* A game time years in is held no finer than about 6e-8 s, so a run's start plus its length, less its start, can come out longer than the run. */
  it.each([
    690_000, 700_000, 710_000, 720_000, 730_000, 740_000,
  ])("gives a store's amount at the run's own end, years in, on an orbit %d m across its half", async (sma) => {
    const at = 350_004_211.096498;
    mount();
    hear(
      {
        craft: poweredCraft([powerRow("light", -0.01, false)], 839, 960),
        orbit: { ...craft()["vessel.orbit"], epoch: at, sma },
      },
      at,
    );
    await until(() => expect(liveRunNow()?.startUt).toBe(at));
    const run = liveRunNow();
    const end = run?.endUt ?? Number.NaN;
    expect(run?.storeAt?.(end, "ElectricCharge")).toBeLessThan(839);
    expect(run?.stateAt(end)).toBeDefined();
    expect(
      runFromRelay(
        JSON.parse(JSON.stringify(given.at(-1)?.relayed())),
      ).storeAt?.(end, "ElectricCharge"),
    ).toBeLessThan(839);
  }, 60_000);

  it("flies a run from the readings and gives it to the store", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    await landed();
    expect(liveRunNow()?.endReason).toBe("one orbit ahead");
    expect(liveRunNow()?.gaps).toEqual([]);
    expect(asks).toBe(0);
  });

  it("ends the run where the craft comes to the highest terrain when the game gives no ground", async () => {
    mount();
    hear({ orbit: FALLING() });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() =>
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
    await until(() =>
      expect(liveRunNow()?.endReason).toBe("the craft reaches the ground"),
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    await until(() =>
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
    await until(() =>
      expect(liveRunNow()?.notKnown).toBe(
        "the ground height under the craft is not read",
      ),
    );
  });

  it("does not fly again for a reading that changes nothing it is flown against", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    hear({}, UT + 5);
    await landed();
    expect(predictions).toBe(flown);
  });

  it("keeps one run through 200 samples of a stable orbit while SAS holds the attitude and its axis outputs come and go", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
      await landed();
    }
    await landed();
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

    const settle = landed;

    const begin = async () => {
      measuredModel();
      mount();
      h.say("test.measured", 2.5);
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await settle();
      return predictions;
    };

    it("keeps one run through 200 readings while every figure moves a little each time", async () => {
      const flown = await begin();
      for (let i = 1; i <= 200; i++) {
        h.say("test.measured", 2.5 * (1 + i * 1e-4));
        await landed();
      }
      await settle();
      expect(predictions).toBe(flown);
    });

    it("does not fly for a game time the game moves by under one step of its clock while warping, and flies for one it moves further", async () => {
      /* A model that states when a crew member last ate, as the game counts it. */
      registerPredictionModel({
        id: "test.meals",
        deps: ["test.meal"],
        build: (topics: Record<string, unknown>) => {
          const lastUt = topics["test.meal"];
          return typeof lastUt === "number"
            ? { id: "test.meals", meal: { lastUt } }
            : undefined;
        },
      } as never);
      mount();
      h.say("test.meal", UT - 500);
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await settle();
      const flown = predictions;
      /* At a hundred times warp the game's clock moves two seconds a step. */
      h.say("time.warp", { warpRate: 100, warpMode: 0 });
      h.say("test.meal", UT - 501.9);
      await settle();
      expect(predictions).toBe(flown);
      /* The warp ending leaves a time set during it as coarse as it was. */
      h.say("time.warp", { warpRate: 1, warpMode: 0 });
      await settle();
      expect(predictions).toBe(flown);
      h.say("test.meal", UT - 504);
      await settle();
      expect(predictions).toBe(flown + 1);
    });

    it("flies for a game time that moves by more than a second once a warp has ended, however coarse the warp's clock was", async () => {
      registerPredictionModel({
        id: "test.meals",
        deps: ["test.meal"],
        build: (topics: Record<string, unknown>) => {
          const lastUt = topics["test.meal"];
          return typeof lastUt === "number"
            ? { id: "test.meals", meal: { lastUt } }
            : undefined;
        },
      } as never);
      mount();
      h.say("test.meal", UT - 500);
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await settle();
      const flown = predictions;
      /* At a thousand times warp the game's clock moves twenty seconds a step. */
      h.say("time.warp", { warpRate: 1_000, warpMode: 0 });
      h.say("test.meal", UT - 515.5);
      await settle();
      expect(predictions).toBe(flown);
      h.say("time.warp", { warpRate: 1, warpMode: 0 });
      await settle();
      expect(predictions).toBe(flown);
      /* The game's clock is fine again, so a time it now moves by ten seconds is a change. */
      h.say("test.meal", UT - 505.5);
      await settle();
      expect(predictions).toBe(flown + 1);
    });

    it("counts a game time from where it stood at the last flight, so a second move under one step of the warping clock flies nothing", async () => {
      registerPredictionModel({
        id: "test.meals",
        deps: ["test.meal"],
        build: (topics: Record<string, unknown>) => {
          const lastUt = topics["test.meal"];
          return typeof lastUt === "number"
            ? { id: "test.meals", meal: { lastUt } }
            : undefined;
        },
      } as never);
      mount();
      h.say("test.meal", UT - 500.5);
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await settle();
      /* At a hundred times warp the game's clock moves two seconds a step. */
      h.say("time.warp", { warpRate: 100, warpMode: 0 });
      h.say("test.meal", UT - 502);
      await settle();
      const flown = predictions;
      /* The craft is read 5 km along its orbit from the run twice, which flies the run again with the time as it now reads. */
      for (const at of [UT + 100, UT + 200]) {
        const orbit = orbitAtTime(at);
        h.say(
          "vessel.orbit",
          {
            ...orbit,
            meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + 5_000 / orbit.sma,
          },
          at,
        );
        await landed();
      }
      await until(() => expect(liveRunNow()?.startUt).toBe(UT + 200));
      await settle();
      expect(predictions).toBe(flown + 1);
      h.say("test.meal", UT - 503.5);
      await settle();
      expect(predictions).toBe(flown + 1);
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
        await landed();
      }
      await settle();
      expect(predictions).toBe(flown);
    });

    it("does not fly however far small moves carry a figure from what the run was flown with", async () => {
      const flown = await begin();
      for (const face of [2.9, 3.3, 3.7, 4.1, 4.5, 4.9, 5.3, 9, 25]) {
        h.say("test.measured", face);
        await landed();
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
    const settle = landed;
    const begin = async () => {
      mount();
      hear({ craft: poweredCraft(rows(true, -0.001, 0.0015), 5000, 10000) });
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
        await landed();
      }
      await settle();
      expect(predictions).toBe(flown);
    });
  });

  it("keeps a newer run standing while what it is flown against changes faster than a flight lands", async () => {
    superseding = true;
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    const orbit = craft()["vessel.orbit"];
    /* The stage changes at every reading, and a flight lands once three more readings have been heard after the one it was sent at. */
    const sent: (() => void)[][] = [];
    holding = [];
    let newest = UT;
    for (let i = 1; i <= 40; i++) {
      const wire = craft();
      h.say(
        "vessel.structure",
        Object.assign({}, wire["vessel.structure"], { currentStage: i % 2 }),
        UT + i,
      );
      h.say("vessel.orbit", { ...orbit, epoch: UT + i }, UT + i);
      await landed();
      sent.push(holding.splice(0));
      for (const land of sent[i - 4] ?? []) land();
      await landed();
      if (i === 30) newest = liveRunNow()?.startUt ?? UT;
    }
    expect(newest).toBeGreaterThan(UT + 10);
    expect(predictions - flown).toBeLessThan(20);
  });

  it("drops the run, and the flight in the air, as soon as a stage arms a parachute", async () => {
    mount();
    const wire = craft();
    const structure = (currentStage: number) =>
      Object.assign({}, wire["vessel.structure"], { currentStage });
    hear({ craft: chutedCraft(0), structure: structure(1) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    holding = [];
    h.say("vessel.control", control({ throttle: 0.5 }), UT + 1);
    await landed();
    const flown = predictions;

    h.say("vessel.structure", structure(0), UT + 2);
    await landed();
    expect(liveRunNow()).toBeUndefined();
    expect(predictions).toBe(flown + 1);

    given = [];
    landAll();
    await until(() => expect(liveRunNow()).toBeDefined());
    await landed();
    /* The flight for the stowed canopy came down and was not given. */
    expect(given.filter((run) => run !== undefined)).toHaveLength(1);
  });

  /** The craft of {@link chutedCraft}, its parachute reported as `state` with no stage of it fired. */
  function reportedChute(state: string) {
    const wire = chutedCraft(0);
    Object.assign(wire["vessel.parts"].parts[0], {
      moduleStates: [{ type: "parachute", state }],
    });
    return wire;
  }

  it.each([
    { from: "stowed", to: "armed" },
    { from: "armed", to: "broken" },
    { from: "extended", to: "broken" },
    { from: "armed", to: "stowed" },
  ])("drops the run at once when a parachute goes from $from to $to by hand", async ({
    from,
    to,
  }) => {
    mount();
    const wire = craft();
    const structure = Object.assign({}, wire["vessel.structure"], {
      currentStage: 1,
    });
    hear({ craft: reportedChute(from), structure });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    holding = [];
    const flown = predictions;

    h.say("vessel.parts", reportedChute(to)["vessel.parts"], UT + 2);
    await landed();
    expect(liveRunNow()).toBeUndefined();
    expect(predictions).toBe(flown + 1);

    landAll();
    await until(() => expect(liveRunNow()).toBeDefined());
  });

  it("drops the run at once when the game is loaded, and flies none from the readings before the load", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;

    newTimeline();
    expect(liveRunNow()).toBeUndefined();
    /* The loaded game's parts arrive ahead of its orbit */
    h.say("vessel.parts", craft()["vessel.parts"], UT - 5);
    await landed();
    expect(liveRunNow()).toBeUndefined();
    expect(predictions).toBe(flown);

    hear({ orbit: { ...craft()["vessel.orbit"], epoch: UT - 5 } }, UT - 5);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT - 5));
  });

  it("flies one new run as an armed parachute opens, keeping the one that stands", async () => {
    mount();
    hear({ craft: reportedChute("armed") });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    holding = [];
    const flown = predictions;

    h.say("vessel.parts", reportedChute("extended")["vessel.parts"], UT + 2);
    await landed();
    expect(liveRunNow()).toBeDefined();
    expect(predictions).toBe(flown + 1);

    /* The same states heard again start nothing */
    h.say("vessel.parts", reportedChute("extended")["vessel.parts"], UT + 3);
    await landed();
    expect(predictions).toBe(flown + 1);
    landAll();
  });

  it("flies an empty run again less and less often while its reason lasts", async () => {
    mount();
    const noTerrain = bodies();
    const kerbin = noTerrain.bodies[1] as Record<string, unknown>;
    kerbin.highestTerrain = null;
    hear({ orbit: FALLING(), bodies: noTerrain });
    await until(() => expect(liveRunNow()?.notKnown).toBeDefined());
    const empty = () => given.filter((run) => run?.notKnown !== undefined);
    const first = empty().length;
    for (let i = 1; i <= 40; i++) {
      h.say("vessel.orbit", { ...FALLING(), epoch: UT + i }, UT + i);
      await landed();
    }
    await landed();
    /* Retried at the 1st, 3rd, 7th, 15th and 31st reading after it. */
    expect(empty().length - first).toBe(5);
  });

  describe("through a flight from the pad to the sea", () => {
    let wall: number;
    let flights: { because: string; changed: readonly string[] }[];
    const heardLog = {
      send(entries: readonly { message: string; context?: unknown }[]) {
        for (const entry of entries) {
          if (!entry.message.endsWith("flight started")) continue;
          const context = entry.context;
          if (typeof context !== "object" || context === null) continue;
          if (!("because" in context)) continue;
          if (typeof context.because !== "string") continue;
          flights.push({
            because: context.because,
            changed:
              "changed" in context && Array.isArray(context.changed)
                ? context.changed.map(String)
                : [],
          });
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
      await landed();
    };

    /** Hears `count` readings `seconds` of game time apart, and returns how many runs were started for each reason over them. */
    const phase = async (count: number, seconds = 1.2) => {
      const from = flights.length;
      for (let i = 0; i < count; i++) await reading(seconds);
      await landed();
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
        await landed();
      }
      await landed();
      stop?.();
      return flights.filter(
        (flight) =>
          flight.because === "what the run is flown against changed" &&
          !(
            flight.changed.length > 0 &&
            flight.changed.every((path) => path.startsWith("pointing"))
          ),
      ).length;
    };

    /** How many of the flights just counted were for the craft being turned under a burn and nothing else. */
    const turnFlights = () =>
      flights.filter(
        (flight) =>
          flight.changed.length > 0 &&
          flight.changed.every((path) => path.startsWith("pointing")),
      ).length;

    /** How many degrees the craft's pointing moves through the ticks, reading to reading. */
    const degreesTurned = (ticks: Tick[]) => {
      const rad = Math.PI / 180;
      const pointings = ticks.flatMap((tick) => {
        const { heading, pitch } = tick.topics["vessel.attitude"] ?? {};
        return typeof heading === "number" && typeof pitch === "number"
          ? [{ heading, pitch }]
          : [];
      });
      return pointings.reduce((sum, now, i) => {
        if (i === 0) return 0;
        const was = pointings[i - 1];
        const along =
          Math.sin(now.pitch * rad) * Math.sin(was.pitch * rad) +
          Math.cos(now.pitch * rad) *
            Math.cos(was.pitch * rad) *
            Math.cos((now.heading - was.heading) * rad);
        return sum + Math.acos(Math.min(1, Math.max(-1, along))) / rad;
      }, 0);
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
      /* Counted before the ticks are heard, since hearing a reading wraps its figures in place. */
      const turned = degreesTurned(climb);
      const flown = await changeFlights(climb);
      expect(changes).toBe(28);
      expect(flown).toBeGreaterThan(changes / 2);
      expect(flown).toBeLessThanOrEqual(1 + changes);
      /* Turning the craft under a burn flies it too: at least once, and never more than once a degree turned. */
      expect(turnFlights()).toBeGreaterThan(0);
      expect(turnFlights()).toBeLessThanOrEqual(turned);
    });

    it("flies once through a recorded orbit under SAS, heard at every tick and at every eighth as warp spaces them", async () => {
      const orbit = hero.slice(orbiting);
      expect(changesIn(orbit)).toBe(0);
      /** The flights just counted that were for a reading the run had drifted from further than any run before it. */
      const driftFlights = () =>
        flights.filter((flight) =>
          flight.because.endsWith("outside the spread"),
        ).length;
      expect(await changeFlights(orbit)).toBe(1);
      expect(driftFlights()).toBeLessThanOrEqual(2);
      expect(await changeFlights(orbit.filter((_, i) => i % 8 === 0))).toBe(1);
      expect(driftFlights()).toBeLessThanOrEqual(1);
    });

    it("flies a craft coasting two turns of a recorded orbit again only as it passes the middle of each run", async () => {
      /* Each reading is the seconds since the first, then the orbit's epoch in the same seconds, its size, eccentricity, inclination, ascending node, low point and mean anomaly at the epoch. */
      const orbitOf = (r: readonly number[]) => ({
        ...craft()["vessel.orbit"],
        mu: coastTwoTurns.mu,
        epoch: UT + r[1],
        sma: r[2],
        ecc: r[3],
        inc: r[4],
        lan: r[5],
        argPe: r[6],
        meanAnomalyAtEpoch: r[7],
      });
      const [first, ...rest] = coastTwoTurns.readings;
      flights = [];
      mount();
      hear({ orbit: orbitOf(first) }, UT + first[0]);
      await landed();
      for (const r of rest) {
        wall += 1200;
        h.say("vessel.orbit", orbitOf(r), UT + r[0]);
        await landed();
      }
      /* The first is the run the craft's first readings are flown for. */
      expect(flights.slice(1).map((f) => f.because)).toEqual([
        "the run nears its end",
        "the run nears its end",
        "the run nears its end",
      ]);
    }, 120_000);

    it("flies again within two readings of the craft being read 5 km further round the recorded orbit than the run has it", async () => {
      const orbit = hero.slice(orbiting);
      const from = Math.floor(orbit.length / 2);
      /** A figure of the recording as a number, whether or not an earlier test has heard the tick and left it wrapped with its unit. */
      const plain = (figure: unknown) =>
        typeof figure === "object" && figure !== null && "magnitude" in figure
          ? Number(figure.magnitude)
          : Number(figure);
      /** The tick with its orbit read 5 km further round, and no flight reading, which would still be of the place recorded. */
      const moved = (tick: Tick): Tick => {
        const read = tick.topics["vessel.orbit"];
        if (!read) return tick;
        return {
          ...tick,
          topics: {
            ...tick.topics,
            "vessel.flight": undefined,
            "vessel.orbit": {
              ...read,
              meanAnomalyAtEpoch:
                plain(read.meanAnomalyAtEpoch) + 5000 / plain(read.sma),
            },
          },
        };
      };
      const missed = () =>
        flights.filter(
          (flight) => flight.because === "orbit reading outside the spread",
        ).length;
      flights = [];
      mount();
      const heardTo = async (ticks: Tick[]) => {
        for (const tick of ticks) {
          wall += 1200;
          hear(recorded(tick), tick.ut);
          await landed();
        }
        await landed();
      };
      await heardTo(orbit.slice(0, from));
      const before = missed();
      /* The first reading flies the run only where the reading before it lay outside the spread as well, which depends on the run that stood then. */
      await heardTo([moved(orbit[from])]);
      expect(missed()).toBeLessThanOrEqual(before + 1);
      await heardTo([moved(orbit[from + 1])]);
      expect(missed()).toBe(before + 1);
      /* The run flown from the craft's new place holds for the readings that follow. */
      await heardTo(orbit.slice(from + 2, from + 12).map(moved));
      expect(missed()).toBe(before + 1);
      stop?.();
    });

    it("goes on flying again for a target that thrusts steadily away from where each run has it", async () => {
      mount();
      hear({ target: targetOn(720_000) });
      await until(() => expect(liveRunNow()?.targetAt).toBeDefined());
      await landed();
      flights = [];
      /* The target gains a centimetre a second each second, as under an ion engine, from where each run began it. */
      const THRUST = 0.01;
      let furthest = 0;
      for (let at = UT + 10; at <= UT + 1500; at += 10) {
        wall += 1200;
        const run = liveRunNow();
        const modelled = run?.targetAt?.(at);
        if (!run || !modelled) throw new Error(`no target at ${at - UT}`);
        const since = at - run.startUt;
        const [x, y, z] = modelled.orbitRelativePosition;
        const [vx, vy, vz] = modelled.orbitRelativeVelocity;
        const away = (THRUST * since ** 2) / 2;
        furthest = Math.max(furthest, away);
        h.say("vessel.orbit", orbitAtTime(at), at);
        h.say(
          "vessel.target",
          {
            ...targetOn(720_000),
            orbitRelativePosition: { x: x + away, y, z },
            orbitRelativeVelocity: { x: vx + THRUST * since, y: vy, z: vz },
          },
          at,
        );
        await landed();
      }
      const missed = flights.filter(
        (flight) => flight.because === "target reading outside the spread",
      ).length;
      /* The misses of the runs before never come to excuse the thrust: no run is left standing with the target a kilometre from where it has it. */
      expect(missed).toBeGreaterThan(5);
      expect(furthest).toBeLessThan(1000);
    }, 120_000);

    it("flies once through a recorded descent to the sea", async () => {
      expect(await changeFlights(descent)).toBe(1);
    });
  });

  describe("with a chart asking for spans while the live run is being flown", () => {
    /** A reading of the craft as a span holds it, from the wire. */
    const reading = (topic: string, wire: unknown, at = UT) =>
      ({
        validAt: at,
        payload:
          wire === null
            ? null
            : wrapTopicPayload(topic as never, wire as never),
        meta: makeMeta({
          validAt: at,
          deliveredAt: at,
          source: "vessel:fixture",
          quality: Quality.OnRails,
        }),
        epoch: 0,
      }) as TimelinePoint<unknown>;

    /** Asks for the span of `seconds` from the readings of `wire` at `from`, as a chart at warp does. */
    const askSpan = (
      key: string,
      seconds: number,
      wire: Record<
        | "vessel.orbit"
        | "vessel.parts"
        | "vessel.flightModel"
        | "vessel.structure"
        | "vessel.identity",
        unknown
      > = craft(),
      from = UT,
    ) =>
      spanRunFor(key, () => ({
        fromUt: from,
        toUt: from + seconds,
        readings: {
          "vessel.orbit": reading("vessel.orbit", wire["vessel.orbit"], from),
          "vessel.parts": reading("vessel.parts", wire["vessel.parts"], from),
          "vessel.flightModel": reading(
            "vessel.flightModel",
            wire["vessel.flightModel"],
            from,
          ),
          "vessel.structure": reading(
            "vessel.structure",
            wire["vessel.structure"],
            from,
          ),
          "vessel.identity": reading(
            "vessel.identity",
            wire["vessel.identity"],
            from,
          ),
          "vessel.control": reading("vessel.control", control(), from),
          "trackingStation.bodies": reading(
            "trackingStation.bodies",
            bodies(),
            from,
          ),
        },
      }));

    it("leaves the live run standing when a span is sent while its flight is in the air", async () => {
      superseding = true;
      mount();
      hear();
      askSpan("span-1", 10);
      askSpan("span-2", 600);

      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await until(() => expect(askSpan("span-1", 10)).not.toBe("asking"));
      expect(given.filter((run) => run?.notKnown !== undefined)).toEqual([]);
      expect(liveRunNow()?.notKnown).toBeUndefined();
    });

    it("drains a store across a span at the rate the readings showed the live run", async () => {
      const rows = [powerRow("light", -0.2, false)];
      mount();
      hear({ craft: poweredCraft(rows, 1400, 1500) });
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      /* The game draws 0.3 a second where the model has 0.2, and the live run takes that up. */
      for (let at = UT + 20; at <= UT + 600; at += 20) {
        h.say("vessel.orbit", orbitAtTime(at), at);
        h.say(
          "vessel.parts",
          poweredCraft(rows, 1400 - 0.3 * (at - UT), 1500)["vessel.parts"],
          at,
        );
        await landed();
      }
      const from = UT + 600;
      const wire = {
        ...poweredCraft(rows, 1220, 1500),
        "vessel.orbit": orbitAtTime(from),
      };
      const span = await until(() => {
        const run = askSpan("span-drain", 100, wire, from);
        if (run === "asking" || run === undefined)
          throw new Error("the span is not flown yet");
        return run;
      });
      expect(span.storeAt?.(from + 100, "ElectricCharge")).toBeCloseTo(1190, 1);
    }, 30_000);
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));

      hear({ craft: earlier(3_000) }, UT - 3_000);

      expect(liveRunNow()).toBeUndefined();
    });

    it("flies again from the earlier readings, so the instants after them are covered", async () => {
      mount();
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));

      hear({ craft: earlier(3_000) }, UT - 3_000);

      await until(() => expect(liveRunNow()?.startUt).toBe(UT - 3_000));
      expect(liveRunNow()?.stateAt(UT - 2_990)).toBeDefined();
    });

    it("lands no flight that was in the air from the later readings", async () => {
      mount();
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const wire = craft();
      h.say("vessel.control", control({ throttle: 0.5 }), UT + 10);
      h.say(
        "vessel.orbit",
        { ...wire["vessel.orbit"], epoch: UT + 10 },
        UT + 10,
      );

      hear({ craft: earlier(3_000) }, UT - 3_000);

      await until(() => expect(liveRunNow()?.startUt).toBe(UT - 3_000));
      await landed();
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await landed();
      const flown = predictions;
      for (let i = 1; i <= 4; i++) {
        h.say("test.crew", 0.1 + i * 1e-4);
        await landed();
      }
      expect(predictions).toBe(flown);
    });

    it("flies again for a level that jumps", async () => {
      levels();
      mount();
      h.say("test.crew", 0.1);
      hear();
      h.say("test.crew", 0.1);
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await landed();
      const flown = predictions;
      h.say("test.crew", 0.6);
      /* The run that stands gave 0.1 for this moment, and the next reading of the orbit is what a run can be flown from. */
      h.say("vessel.orbit", craft()["vessel.orbit"], UT + 1);
      await until(() => expect(predictions).toBe(flown + 1));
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
      await until(() => expect(liveRunNow()?.startUt).toBe(at));
    };

    it("asks once for the flights that start and end inside what was answered, while every message fits the orbits again", async () => {
      mountCounting();
      hear({ bodies: refitted(0) });
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const asked = bodyAsks;
      expect(asked).toBeGreaterThan(0);
      /* Each command ends the run it is flown with ten seconds on, and the next is sent before that. */
      for (const at of [UT + 1, UT + 2, UT + 3, UT + 9]) await flyFrom(at);
      expect(predictions).toBeGreaterThanOrEqual(5);
      expect(bodyAsks).toBe(asked);
      expect(liveRunNow()?.notKnown).toBeUndefined();
    });

    it("asks again for a flight that ends past what was answered", async () => {
      mountCounting();
      hear({ bodies: refitted(0) });
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const asked = bodyAsks;
      /* One turn of the craft's orbit is under 2,000 s, and the bodies were asked over two of them. */
      await flyFrom(UT + 10_000);
      /* Kerbin and the Mun, each by the accurate answer and by the analytic one. */
      expect(bodyAsks - asked).toBeGreaterThanOrEqual(4);
    });

    it("asks again when the game lists other bodies", async () => {
      mountCounting();
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT + 1));
      expect(bodyAsks).toBeGreaterThan(asked);
    });
  });

  it("flies again when a command is sent, and applies it when it arrives", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(predictions).toBeGreaterThan(flown));
    await until(() => {
      const after = liveRunNow()?.stateAt(UT + 200)?.ecc;
      expect(after).toBeGreaterThan((before ?? 0) + 0.01);
    });
  });

  it("is not known while something other than the held controls steers the craft", async () => {
    mount();
    hear({ control: control({ flyByWire: true }) });
    await until(() =>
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
    await until(() =>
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
      await until(() => expect(lastAero?.data).toEqual({ tables: "first" }));
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      expect(liveRunNow()?.notKnown).toBeUndefined();
      expect(lastAero?.module).toEqual({ url: "blob:far", export: "far" });
    });

    it("is not known until the model's data arrives, and flies again when the data changes", async () => {
      registerFar();
      mount();
      hearFar();
      await until(() =>
        expect(liveRunNow()?.notKnown).toContain("no aero model"),
      );
      h.say("aero.editorTables", { tables: "first" });
      await until(() => expect(liveRunNow()?.notKnown).toBeUndefined());
      h.say("aero.editorTables", { tables: "second" });
      await until(() => expect(lastAero?.data).toEqual({ tables: "second" }));
    });
  });

  it("flies again for a reading that misses by more than the run has missed before, once a newer orbit reading is in", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await landed();
    expect(predictions).toBe(flown);
    const orbit = wire["vessel.orbit"];
    h.say("vessel.orbit", { ...orbit, epoch: UT + 60 }, UT + 60);
    await until(() => expect(predictions).toBeGreaterThan(flown));
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 60));
  });

  describe("with nothing reading the run", () => {
    const settle = landed;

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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT + 30));
      expect(predictions).toBe(1);
    });

    it("takes the run that stands away when a flight comes due unread, so a later reader is shown none of a spent run", async () => {
      mount();
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      readElsewhere = false;
      hear({ control: control({ throttle: 1 }) }, UT + 5);
      await settle();
      expect(predictions).toBe(flown);
      expect(liveRunNow()).toBeUndefined();

      expect(liveRunForReading()).toBeUndefined();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT + 5));
      expect(predictions).toBe(flown + 1);
    });

    it("keeps flying while a reading on this page takes its values", async () => {
      readElsewhere = false;
      mount();
      hear();
      liveRunForReading();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      liveRunForReading();
      hear({ control: control({ throttle: 1 }) }, UT + 5);
      await until(() => expect(predictions).toBeGreaterThan(flown));
      await until(() => expect(liveRunNow()).toBeDefined());
    });

    it("flies at once when a station is attached", async () => {
      readElsewhere = false;
      mount();
      hear();
      await settle();
      expect(predictions).toBe(0);
      readElsewhere = true;
      readerArrived();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
        await landed();
      }
    };

    it("does not fly again at each reading as the root part turns through the vertical", async () => {
      mount();
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await goRound(20, false);
      const run = liveRunNow();
      expect(
        run?.spreadAt((run?.startUt ?? UT) + 1)?.altitudeAsl,
      ).toBeUndefined();
    });
  });

  it("does not fly again for an orbit reading that counts the same place from another low point, and does for two readings further round", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const orbit = craft()["vessel.orbit"];
    const meanAnomaly = Number(orbit.meanAnomalyAtEpoch);
    const turn = (5 * Math.PI) / 180;
    /* A first reading a ten-thousandth of a radian round from the run gives the spread something to hold. */
    h.say(
      "vessel.orbit",
      { ...orbit, meanAnomalyAtEpoch: meanAnomaly + 1e-4 },
      UT + 20,
    );
    await landed();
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
    await landed();
    expect(predictions).toBe(flown);
    /* One reading a hundredth of a radian round can be the reading's own fault; the next one there shows it is the craft. */
    h.say(
      "vessel.orbit",
      { ...orbit, meanAnomalyAtEpoch: meanAnomaly + 0.01 },
      UT + 60,
    );
    await landed();
    expect(predictions).toBe(flown);
    h.say(
      "vessel.orbit",
      { ...orbit, meanAnomalyAtEpoch: meanAnomaly + 0.01 },
      UT + 80,
    );
    await until(() => expect(predictions).toBe(flown + 1));
  });

  it("does not fly again for an orbit reading that puts the craft in the same place on an orbit of another eccentricity", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await landed();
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
    await landed();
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await landed();
    h.say("vessel.orbit", reading(2.08), UT + 2.08);
    await landed();
    expect(predictions).toBe(flown);
  });

  /*
   * A craft high over Kerbin with the Mun pulling on it, whose orbit is read
   * at `lag` seconds after the instant its elements describe. `put` turns each
   * later reading that many radians round the orbit from where the craft is.
   */
  const heardUnderPull = async (lag: number, put = 0) => {
    const pulling = await PullingBodies.from(UT);
    predictions = 0;
    given = [];
    stop = startLiveRun({
      readElsewhere: () => readElsewhere,
      onRun: (run) => given.push(run),
      watch: h.watch,
      paths: () => pulling,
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
    const orbit = craft()["vessel.orbit"];
    const mu = Number(orbit.mu);
    const high = { ...orbit, sma: 7_000_000, ecc: 0.01 };
    const degrees = 180 / Math.PI;
    const start = stateAtEpoch({ ...high, epoch: UT } as never);
    if (!start) throw new Error("the orbit places the craft nowhere");
    /** The orbit the craft is on at `at`, on the path the pulling bodies give it. */
    const describedAt = async (at: number) => {
      const there = at > UT ? await pulling.carry(start, UT, at) : start;
      const read = elementsFromState(
        { position: there.pos, velocity: there.vel },
        mu,
        at,
      );
      return {
        ...high,
        sma: read.sma,
        ecc: read.ecc,
        inc: read.inc * degrees,
        lan: read.lan * degrees,
        argPe: read.argPe * degrees,
        meanAnomalyAtEpoch: read.meanAnomalyAtEpoch + (at > UT ? put : 0),
        epoch: at,
      };
    };
    hear({ orbit: await describedAt(UT) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    for (const at of [UT + 20, UT + 40, UT + 60]) {
      h.say("vessel.orbit", await describedAt(at), at + lag);
      await landed();
    }
    return predictions - flown;
  };

  it("does not fly again for orbit readings heard long after the instant they describe, of a craft the Mun is pulling", async () => {
    expect(await heardUnderPull(3_600)).toBe(0);
  });

  it("flies again for orbit readings heard long after the instant they describe that put the craft off its path", async () => {
    expect(await heardUnderPull(3_600, 0.001)).toBeGreaterThan(0);
  });

  it("holds the run for orbit readings a physics step old of a craft the Mun is pulling, and flies again where they put it off its path", async () => {
    expect(await heardUnderPull(0.02)).toBe(0);
    stop?.();
    expect(await heardUnderPull(0.02, 0.001)).toBeGreaterThan(0);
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(release).toBeDefined());
    /* The run that stands is the first one still, and each reading is further from it than the last. */
    miss(1_800, UT + 70);
    h.say("vessel.orbit", { ...orbit, epoch: UT + 80 }, UT + 80);
    miss(3_600, UT + 90);
    h.say("vessel.orbit", { ...orbit, epoch: UT + 100 }, UT + 100);
    await landed();
    expect(predictions).toBe(2);
    release?.();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 60));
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
    await until(() => expect(liveRunForReading()?.notKnown).toBeDefined());
    expect(liveRunNow()?.startUt).toBe(liveRunNow()?.endUt);
    const orbit = craft()["vessel.orbit"];
    h.say("vessel.orbit", { ...orbit, epoch: UT + 10 }, UT + 10);
    await until(() => expect(liveRunNow()?.notKnown).toBeUndefined());
    expect(liveRunNow()?.endUt).toBeGreaterThan(liveRunNow()?.startUt ?? 0);
    expect(predictions).toBe(2);
  });

  it("hands the run the craft's roll with a bank to the right positive, which is the wire's roll turned about", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    h.say("vessel.attitude", { heading: 90, pitch: 0, roll: 30 });
    h.say("vessel.control", control({ throttle: 0.5 }));
    await until(() => expect(lastInput?.start?.attitude?.roll).toBe(-30));
  });

  it("hands the run how the craft turns and the height below which the game's scene does, and neither where the game gives none", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    expect(lastInput?.start).not.toHaveProperty("turn");
    expect(lastInput?.start).not.toHaveProperty("sceneTurnsBelow");
    h.say("vessel.attitude", {
      heading: 90,
      pitch: 0,
      roll: 0,
      pitchRate: 0.01,
      yawRate: -0.02,
      rollRate: 0.03,
      sceneTurnsBelow: 100_000,
    });
    h.say("vessel.control", control({ throttle: 0.5 }));
    await until(() =>
      expect(lastInput?.start).toMatchObject({
        turn: { pitch: 0.01, yaw: -0.02, roll: -0.03 },
        sceneTurnsBelow: 100_000,
      }),
    );
  });

  it("holds the craft's place and velocity about its body, and the cubic between samples keeps a circular orbit round", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    hear({ control: control({ throttle: 1 }) });
    await until(() =>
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
    await until(() =>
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
    await until(() => expect(liveRunNow()?.targetAt).toBeDefined());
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
    await until(() => expect(liveRunNow()?.targetAt).toBeDefined());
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
    await until(() => expect(liveRunNow()?.targetAt).toBeDefined());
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
    await until(() => expect(liveRunNow()?.targetAt).toBeDefined());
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
    await until(() => expect(liveRunNow()?.targetAt).toBeDefined());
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
    await until(() => expect(liveRunNow()?.targetEndReason).toBeDefined());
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(liveRunNow()?.targetAt).toBeDefined());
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    expect(liveRunNow()?.notKnown).toBeUndefined();
  });

  describe("with a science lab aboard", () => {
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      expect(
        liveRunNow()?.storeAt?.(UT, labDataStore(lab().partId)),
      ).toBeUndefined();
    });

    it("does not fly again for a reading of the lab that is what the run says", async () => {
      mount();
      h.say("science.lab", [lab()]);
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      const id = lab().partId;
      const modelled = liveRunNow()?.storeAt?.(UT + 100, labDataStore(id)) ?? 0;
      h.say(
        "science.lab",
        [lab({ dataStored: value("Mit", modelled) })],
        UT + 100,
      );
      await landed();
      expect(predictions).toBe(flown);
    });

    describe("where the game drains the lab half as fast again as its figures give", () => {
      const truth = (at: number) => 100 * Math.exp(-0.003 * (at - UT));

      /** Hears the lab every ten seconds for twenty minutes, with its science as `scienceAt` gives it, and returns how many runs were flown over them. */
      /** Hears the lab's data drain for twenty minutes and gives the flights that took. Where `behind`, each run lands after the reading that follows the one it was flown from. */
      const drain = async (
        scienceAt: (at: number) => number,
        behind = false,
      ) => {
        const held = (at: number) =>
          lab({
            dataStored: value("Mit", truth(at)),
            storedScience: value("science", scienceAt(at)),
          });
        mount();
        h.say("science.lab", [held(UT)]);
        hear();
        await until(() => expect(liveRunNow()?.startUt).toBe(UT));
        const flown = predictions;
        if (behind) holding = [];
        for (let at = UT + 10; at <= UT + 1_200; at += 10) {
          heardBeforeLanding(() => {
            h.say("vessel.orbit", orbitAtTime(at), at);
            h.say("science.lab", [held(at)], at);
          });
          await landed();
        }
        landAll();
        await landed();
        return predictions - flown;
      };

      it("takes up the rate the data drains at, and the science it makes", async () => {
        const made = (at: number) => 3 + 5 * (100 - truth(at));
        expect(await drain(made)).toBeLessThanOrEqual(10);
        const id = lab().partId;
        const ahead = UT + 1_500;
        const run = liveRunNow();
        expect(
          (run?.storeAt?.(ahead, labDataStore(id)) ?? 0) / truth(ahead),
        ).toBeCloseTo(1, 1);
        expect(
          (run?.storeAt?.(ahead, labScienceStore(id)) ?? 0) / made(ahead),
        ).toBeCloseTo(1, 1);
      }, 60_000);

      it("takes up a lab whose science is read as staying where it was", async () => {
        expect(await drain(() => 3)).toBeLessThanOrEqual(10);
        const id = lab().partId;
        const ahead = UT + 1_500;
        const run = liveRunNow();
        expect(
          (run?.storeAt?.(ahead, labDataStore(id)) ?? 0) / truth(ahead),
        ).toBeCloseTo(1, 1);
        expect(run?.storeAt?.(ahead, labScienceStore(id))).toBeCloseTo(3, 0);
      }, 60_000);

      it("takes up the rate the data drains at where each run lands after the reading that follows the one it was flown from", async () => {
        expect(await drain(() => 3, true)).toBeLessThanOrEqual(10);
        const ahead = UT + 1_500;
        expect(
          (liveRunNow()?.storeAt?.(ahead, labDataStore(lab().partId)) ?? 0) /
            truth(ahead),
        ).toBeCloseTo(1, 1);
      }, 60_000);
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      const store = labScienceStore(lab().partId);
      for (let at = UT + 10; at <= UT + 100; at += 10) {
        const modelled = liveRunNow()?.storeAt?.(at, store);
        if (modelled === undefined) throw new Error("no science in the run");
        held(modelled, at);
        hear({}, at);
        await landed();
      }
      await landed();
      expect(predictions).toBe(flown);

      /* The science is sent home, which shows on no part and no switch: only as the amount. */
      held(0, UT + 110);
      hear({}, UT + 110);
      await until(() => expect(predictions).toBe(flown + 1));
      /* From the newest orbit reading, which is the one before the lab's. */
      await until(() => expect(liveRunNow()?.startUt).toBe(UT + 100));
      expect(liveRunNow()?.storeAt?.(UT + 100, store)).toBeCloseTo(0, 6);
      held(liveRunNow()?.storeAt?.(UT + 120, store) ?? Number.NaN, UT + 120);
      hear({}, UT + 120);
      await landed();
      expect(predictions).toBe(flown + 1);
    });

    it("flies again when more data arrives in the lab than the run held", async () => {
      mount();
      h.say("science.lab", [lab()]);
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      const id = lab().partId;
      const modelled = liveRunNow()?.storeAt?.(UT + 100, labDataStore(id)) ?? 0;
      /* The first reading of the lab at a lead time only records the miss, as for any figure, so it is read twice. */
      const reading = (held: number, at: number) =>
        h.say("science.lab", [lab({ dataStored: value("Mit", held) })], at);
      reading(modelled, UT + 50);
      reading(modelled + 200, UT + 100);
      hear({}, UT + 100);
      await until(() => expect(predictions).toBeGreaterThan(flown));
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
      await until(() => expect(liveRunNow()?.delayAt).toBeDefined());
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
      await until(() => expect(liveRunNow()?.delayAt).toBeDefined());
      const away = liveRunNow()?.delayAt?.(UT + 600);
      expect(passes).toBeGreaterThan(0);
      stop();

      mount();
      hearComms({ speed: SPEED });
      hear();
      await until(() => expect(liveRunNow()?.delayAt).toBeDefined());
      const here = liveRunNow()?.delayAt?.(UT + 600);
      expect(here).toMatchObject({ route: [own(), "ground:KSC"] });
      expect(away).toEqual(here);
    });

    it("is not known, with no sentence, when the speed signals travel at is not read", async () => {
      mount();
      hearComms();
      hear();
      await until(() => expect(liveRunNow()?.delayAt).toBeDefined());
      expect(liveRunNow()?.delayAt?.(UT + 600)).toEqual({
        notKnown: "",
      });
    });

    it.each([
      ["on the page's own thread", () => undefined],
      [
        "where the page gives somewhere to work it out",
        (): LiveRunContext["delays"] => {
          const sweeper = inThreadContactSweeper();
          return { delay: (ask) => sweeper.delay(ask) };
        },
      ],
    ])("writes why it is not known to the log once a run, however often the plan changes, %s", async (_, delays) => {
      const noted: string[] = [];
      const heardLog = {
        send(entries: readonly { message: string }[]) {
          for (const { message } of entries)
            if (message.includes("[liveRun delay]")) noted.push(message);
        },
      };
      logger.setEnabled(true);
      logger.addTransport(heardLog as never);
      try {
        mount(undefined, undefined, delays());
        hearComms();
        hear();
        await until(() => expect(liveRunNow()?.delayAt).toBeDefined());
        const flights = predictions;
        for (const openUt of [100_000, 90_000, 80_000]) {
          const before = liveRunNow();
          h.say("comms.contacts", plan([{ openUt: UT + openUt }]));
          await until(() => expect(liveRunNow()).not.toBe(before));
        }
        expect(predictions).toBe(flights);
        expect(noted).toHaveLength(1);
        expect(noted[0]).toContain(reasons.delaySpeedUnread);
      } finally {
        logger.removeTransport(heardLog as never);
        logger.setEnabled(false);
      }
    });

    it("is zero seconds, stated, when signals are not delayed", async () => {
      mount();
      hearComms({ speed: null });
      hear();
      await until(() => expect(liveRunNow()?.delayAt).toBeDefined());
      expect(liveRunNow()?.delayAt?.(UT + 600)).toMatchObject({
        oneWaySeconds: 0,
      });
    });

    it("works the delay again when the plan changes, without flying the craft again", async () => {
      mount();
      hearComms({ speed: SPEED });
      hear();
      await until(() => expect(liveRunNow()?.delayAt).toBeDefined());
      const flights = predictions;
      const before = liveRunNow();
      h.say("comms.contacts", plan([{ openUt: UT + 100_000 }]));
      await until(() => expect(liveRunNow()).not.toBe(before));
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
        await until(() => {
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
      await until(() => expect(liveRunNow()?.delayAt).toBeDefined());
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
      await landed();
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(liveRunNow()?.startUt).toBe(from));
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
      await landed();
      if (predictions > before)
        await until(() =>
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
    /* Flown again as the readings part from the run, in sunlight and again in shadow, and far from once per reading. */
    expect(seen.size).toBeGreaterThanOrEqual(3);
    expect(predictions - flown).toBeGreaterThanOrEqual(2);
    expect(predictions - flown).toBeLessThan(readings / 3);
  }, 60_000);

  it("lets a run stand for a store read steadily off its own path inside its range, and flies once when a reading leaves the range", async () => {
    /*
     * A craft whose light draws 0.2 units a second, with a model that states a
     * further draw it cannot read as between 0.1 a second made and 0.1 drawn,
     * where the game drains the craft at 0.15 a second: every reading is
     * inside what the run gives, which is where the model says the store may
     * lie, though it parts from the middle path by more than the fixed share
     * of the capacity within 15 seconds.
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      for (let at = UT + 2; at <= UT + 120; at += 2) {
        reading(at, 140 - 0.15 * (at - UT));
        await landed();
      }
      await landed();
      expect(predictions).toBe(flown);

      /* A reading the highest draw does not reach flies the run from it, once. */
      reading(UT + 122, 140 - 0.5 * 122);
      await until(() => expect(predictions).toBe(flown + 1));
      await until(() =>
        expect(liveRunNow()?.startUt).toBeGreaterThan(UT + 120),
      );
      reading(UT + 124, 140 - 0.5 * 122 - 0.15 * 2);
      await landed();
      expect(predictions).toBe(flown + 1);
    } finally {
      clearPredictionModels();
    }
  }, 30_000);

  it("flies a draw that swings about the model's own a few times and then lets the run stand", async () => {
    /*
     * A craft whose model draws 0.2 units a second where the game draws 0.26
     * for thirty seconds and 0.14 for the next thirty, turn about: the charge
     * read parts from a run at the model's rate by 1.8 units each half turn,
     * more than the share of the 150 units of capacity a reading may lie off
     * by, and comes back.
     */
    const rows = [powerRow("light", -0.2, false)];
    const HALF = 30;
    const SWING = 0.06;
    const stored = (at: number) => {
      const into = at - UT;
      const turn = into % (2 * HALF);
      return (
        140 -
        0.2 * into -
        (turn < HALF ? SWING * turn : SWING * (2 * HALF - turn))
      );
    };
    const orbit = craft()["vessel.orbit"] as Record<string, number>;
    const rate = Math.sqrt(orbit.mu / orbit.sma ** 3);
    mount();
    hear({ craft: poweredCraft(rows, stored(UT), 150) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const turns: number[] = [];
    let flown = predictions;
    for (let at = UT + 2; at <= UT + 12 * HALF * 2; at += 2) {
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
        poweredCraft(rows, stored(at), 150)["vessel.parts"],
        at,
      );
      await landed();
      if ((at - UT) % (2 * HALF) === 0) {
        turns.push(predictions - flown);
        flown = predictions;
      }
    }
    const sum = (counts: readonly number[]) =>
      counts.reduce((a, b) => a + b, 0);
    /* It is flown for the swing while it learns how far the swing carries the store, and no more than once in the six turns after. */
    expect(sum(turns)).toBeLessThanOrEqual(6);
    expect(sum(turns.slice(6))).toBeLessThanOrEqual(1);
  }, 60_000);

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
        await until(() => expect(liveRunNow()?.startUt).toBe(UT));
        await landed();
        const flown = predictions;
        for (let at = UT + 2; at <= UT + 120; at += 2) {
          reading(at, 0.1 + (at - UT) / 1000);
          await landed();
        }
        await landed();
        expect(predictions).toBe(flown);

        /* A level the run does not reach flies the run from it, once. */
        reading(UT + 122, 0.6);
        await until(() => expect(predictions).toBe(flown + 1));
        await until(() =>
          expect(liveRunNow()?.startUt).toBeGreaterThan(UT + 120),
        );
        reading(UT + 124, 0.602);
        await landed();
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
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const full = liveRunNow()?.events?.find((e) => e.kind === "resource-full");
    expect(full?.resource).toBe("ElectricCharge");
    if (!full) throw new Error("no resource-full event");
    const held = (ut: number) => liveRunNow()?.storeAt?.(ut, "ElectricCharge");
    expect(held(UT)).toBe(4);
    expect(held(full.ut)).toBe(10);
    expect(held(full.ut - 2)).toBeLessThan(10);
    /* Six units short at no more than 1.2 units a second: the 5.2 the panel makes this near the star, less the light's four. */
    expect(full.ut).toBeGreaterThanOrEqual(UT + 5);
    expect(full.ut).toBeLessThan(UT + 30);
  });

  it("says when a store that is draining holds none", async () => {
    mount();
    hear({ craft: poweredCraft([powerRow("command", -4, false)]) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    stop();
    expect(liveRunNow()).toBeUndefined();
  });
});

void value;

describe("a flight from a stated state", () => {
  /** The craft as the controller hears it, typed as the stream hands it over. */
  const stated = (
    over: {
      control?: unknown;
      craft?: ReturnType<typeof craft>;
      orbit?: unknown;
      flight?: unknown;
      identity?: unknown;
      bodies?: unknown;
    } = {},
  ): HeardState => {
    const wire = over.craft ?? craft();
    const typed = <Payload>(topic: TopicId, payload: unknown): Payload => {
      if (typeof payload !== "object" || payload === null)
        throw new Error(`the fixture has no ${topic}`);
      return wrapTopicPayload<Payload>(topic, payload as WireOf<Payload>);
    };
    return {
      orbit: typed("vessel.orbit", over.orbit ?? wire["vessel.orbit"]),
      orbitAt: UT,
      flight: typed(
        "vessel.flight",
        over.flight ?? { ...FLIGHT, altitudeTerrain: FLIGHT.altitudeAsl },
      ),
      parts: typed("vessel.parts", wire["vessel.parts"]),
      model: typed("vessel.flightModel", wire["vessel.flightModel"]),
      structure: typed("vessel.structure", wire["vessel.structure"]),
      identity: typed(
        "vessel.identity",
        over.identity ?? wire["vessel.identity"],
      ),
      bodies: typed("trackingStation.bodies", over.bodies ?? bodies()),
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

  it("makes less of a panel the further the craft is from the star, as the game does", async () => {
    const DUNA = 20_726_155_264;
    const SUN_MU = 1_172_332_794_832_490_500;
    const listed = bodies();
    const starRadius = listed.bodies[0].radius;
    const altitude = DUNA - starRadius;
    /* The game measures the star's light from the star's surface. */
    const made = 1.64 * (13_599_840_256 / (DUNA - starRadius)) ** 2;
    const emptyAt = UT + 50 / (1 - made);
    /* Flown to a minute past the charge running out, and not round the star. */
    const run = flownOf(
      await flyFrom(
        stated({
          craft: poweredCraft(
            [powerRow("light", -1, false), powerRow("solarPanel", 1.64, true)],
            50,
            100,
          ),
          orbit: {
            ...craft()["vessel.orbit"],
            referenceBodyIndex: 0,
            sma: DUNA,
            mu: SUN_MU,
          },
          bodies: {
            ...listed,
            bodies: listed.bodies.map((b, i) =>
              i === 0 ? { ...b, highestTerrain: 0 } : b,
            ),
          },
          identity: Object.assign({}, craft()["vessel.identity"], {
            parentBodyIndex: 0,
          }),
          flight: {
            ...FLIGHT,
            altitudeAsl: altitude,
            altitudeAslCentreOfMass: altitude,
            altitudeTerrain: altitude,
            orbitalSpeed: Math.sqrt(SUN_MU / DUNA),
          },
        }),
        { until: emptyAt + 60 },
        using(),
      ),
    );
    const held = run.storeAt?.(UT + 10, "ElectricCharge");
    expect(((held ?? Number.NaN) - 50) / 10).toBeCloseTo(made - 1, 3);
    const out = run.events?.find((e) => e.condition === "out-of-power");
    expect(out?.ut).toBeCloseTo(emptyAt, 0);
  });

  it("is the live run, flown from the readings the live run was flown from", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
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

  it("is drawn to the end of one turn of its orbit, not held at its last sample before it", async () => {
    const run = flownOf(await flyFrom(stated(), {}, using()));
    expect(run.endReason).toBe("one orbit ahead");
    /* The craft moves over two kilometres a second, so a place held for the half second between the two shows. */
    for (const before of [8, 4, 2, 1, 0.5]) {
      const here = run.stateAt(run.endUt - before)?.position;
      const next = run.stateAt(run.endUt - before + 0.5)?.position;
      if (!here || !next)
        throw new Error(`no place ${before} s before the end`);
      expect(Math.hypot(...here.map((v, k) => v - next[k]))).toBeGreaterThan(
        1000,
      );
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

/** The test craft's orbit as the game reads it at a later time: the same orbit, counted from that time. */
const orbitAtTime = (ut: number): Record<string, number> => {
  const orbit = craft()["vessel.orbit"] as Record<string, number>;
  const rate = Math.sqrt(orbit.mu / orbit.sma ** 3);
  return {
    ...orbit,
    epoch: ut,
    meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + rate * (ut - UT),
  };
};

describe("the live run's controller, where the game departs from the run", () => {
  it("flies the next run as a coast passes the middle of the one that stands, so every reading has a run that reaches it", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const first = liveRunNow();
    if (!first) throw new Error("no run stands");
    const span = first.endUt - first.startUt;
    const flown = predictions;
    const starts = new Set<number>();
    /* The craft coasts on the run through three and a half of its spans, read every 100 game seconds as under warp. */
    for (let at = UT + 100; at <= UT + 3.5 * span; at += 100) {
      expect(liveRunNow()?.stateAt(at)).toBeDefined();
      h.say("vessel.orbit", orbitAtTime(at), at);
      await landed();
      await landed();
      const run = liveRunNow();
      if (!run) throw new Error("no run stands");
      starts.add(run.startUt);
    }
    expect(predictions).toBe(flown + 6);
    /* Each is flown from the first reading past the middle of the run before it. */
    const [, ...renewed] = [...starts];
    expect(
      renewed.map((start) => Math.round((start - UT) / (span / 2))),
    ).toEqual([1, 2, 3, 4, 5, 6]);
  }, 60_000);

  it("flies the next run in time for a reading that comes later than the ones before it, as while time warp speeds up", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const first = liveRunNow();
    if (!first) throw new Error("no run stands");
    const flown = predictions;
    /* The craft coasts on the run, read every 100 game seconds up to 150 short of the run's end. */
    const last = first.endUt - 150;
    const from = UT + ((last - UT) % 100 || 100);
    for (let at = from; at <= last + 1e-6; at += 100) {
      h.say("vessel.orbit", orbitAtTime(at), at);
      await landed();
      await landed();
    }
    /* The next reading comes 190 seconds on, past the end of the first run. */
    const late = last + 190;
    expect(late).toBeGreaterThan(first.endUt);
    expect(liveRunNow()?.stateAt(late)).toBeDefined();
    h.say("vessel.orbit", orbitAtTime(late), late);
    await landed();
    await landed();
    /* One as the craft passed the middle of the first run, and one at the late reading, past the middle of the second. */
    expect(predictions).toBe(flown + 2);
  }, 60_000);

  it("flies again when the amount of a store that only a model gives jumps", async () => {
    /* A model store not held by any part, as a mod's data waiting to be sent: 500 MB draining at 1 a second. */
    const core = firstPart();
    clearPredictionModels();
    registerPredictionModel({
      id: "test.waiting",
      deps: ["test.waiting"],
      build: (topics: Record<string, unknown>) => {
        const amount = topics["test.waiting"];
        if (typeof amount !== "number") return undefined;
        return {
          id: "test.waiting",
          stores: [{ resource: "_waiting", capacity: 1e6, amount }],
          resources: [{ partId: core, resource: "_waiting", perSecond: -1 }],
        };
      },
    } as never);
    try {
      mount();
      h.say("test.waiting", 500);
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await landed();
      expect(liveRunNow()?.storeAt?.(UT + 10, "_waiting")).toBeCloseTo(490, 0);
      const flown = predictions;
      /* The player flags 4000 MB more to send: the forecast still says it all goes in under 9 minutes. */
      h.say("vessel.orbit", orbitAtTime(UT + 20), UT + 20);
      h.say("test.waiting", 4480, UT + 20);
      for (let at = UT + 22; at <= UT + 60; at += 2) {
        h.say("vessel.orbit", orbitAtTime(at), at);
        h.say("test.waiting", 4480 - (at - UT - 20), at);
        await landed();
      }
      await landed();
      expect(predictions).toBeGreaterThan(flown);
    } finally {
      clearPredictionModels();
    }
  }, 30_000);

  it.each([
    ["the name it is registered under", "test.waiting"],
    ["a name of its own", "test.waiting.built"],
  ])(
    "flies once for an amount that jumped between two orbit readings, stated by a model built under %s, while orbit readings go on arriving with no newer reading of the amount",
    async (_, built) => {
      const core = firstPart();
      clearPredictionModels();
      registerPredictionModel({
        id: "test.waiting",
        deps: ["test.waiting"],
        build: (topics: Record<string, unknown>) => {
          const amount = topics["test.waiting"];
          if (typeof amount !== "number") return undefined;
          return {
            id: built,
            stores: [{ resource: "_waiting", capacity: 1e6, amount }],
            resources: [{ partId: core, resource: "_waiting", perSecond: -1 }],
          };
        },
      } as never);
      try {
        mount();
        h.say("test.waiting", 500);
        hear();
        await until(() => expect(liveRunNow()?.startUt).toBe(UT));
        await landed();
        const flown = predictions;
        /* The amount is read 50 game seconds after the orbit, as under warp, so the run flown for it starts at the orbit's reading with the amount of 50 seconds later. */
        h.say("vessel.orbit", orbitAtTime(UT + 100), UT + 100);
        await landed();
        h.say("test.waiting", 4480, UT + 150);
        await landed();
        expect(predictions).toBe(flown + 1);
        /* That run lies 50 off the same reading of the amount, which is not compared with it again. */
        for (let at = UT + 200; at <= UT + 600; at += 100) {
          h.say("vessel.orbit", orbitAtTime(at), at);
          await landed();
        }
        await landed();
        expect(predictions).toBe(flown + 1);
      } finally {
        clearPredictionModels();
      }
    },
    30_000,
  );

  it("flies again once a craft burning under Stability Assist has been turned and has come to rest", async () => {
    const burning = control({
      sasMode: 0 /* StabilityAssist */,
      throttle: 1,
    });
    mount();
    hear({ control: burning });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    await landed();
    const flown = predictions;
    /* The player yaws the craft round by 90 degrees and lets go: SAS holds the new heading. */
    h.say("vessel.control", { ...burning, yaw: 1 }, UT + 1);
    h.say("vessel.attitude", { heading: 135, pitch: 0, roll: 0 }, UT + 1);
    h.say("vessel.control", burning, UT + 2);
    h.say("vessel.attitude", { heading: 180, pitch: 0, roll: 0 }, UT + 2);
    await landed();
    /* Still turning at the last reading: a run flown now would hold a heading the craft may have left. */
    expect(predictions).toBe(flown);
    h.say("vessel.attitude", { heading: 180.2, pitch: 0, roll: 0 }, UT + 3);
    await until(() => expect(predictions).toBe(flown + 1));
    /* The wobble of a craft held where it is flies nothing. */
    for (let at = UT + 4; at <= UT + 10; at++)
      h.say(
        "vessel.attitude",
        { heading: 180 + 0.3 * Math.sin(at), pitch: 0.2, roll: 0 },
        at,
      );
    await landed();
    expect(predictions).toBe(flown + 1);
  }, 30_000);

  it("takes up the rate a store was read at inside its range when the run is next flown, so the run then has the craft empty when it is", async () => {
    /* As the existing range test: middle path draws 0.2, ends 0.1 and 0.3. The game drains at 0.3, the far end, until empty. */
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
      mount();
      hear({ craft: wire });
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const flown = predictions;
      const actualEmpty = UT + 140 / 0.3;
      const read = async (at: number) => {
        h.say("vessel.orbit", orbitAtTime(at), at);
        h.say(
          "vessel.parts",
          poweredCraft(rows, 140 - 0.3 * (at - UT), 150)["vessel.parts"],
          at,
        );
        await landed();
      };
      for (let at = UT + 5; at <= UT + 200; at += 5) await read(at);
      /* Every reading is inside the range, and the run stands. */
      expect(predictions).toBe(flown);
      /* The player turns SAS off, which the run is flown again for. */
      h.say("vessel.control", control({ sas: false }), UT + 200);
      await until(() => expect(predictions).toBe(flown + 1));
      for (let at = UT + 205; at < actualEmpty - 5; at += 5) await read(at);
      await landed();
      const nominal = liveRunNow()?.storeAt?.(
        actualEmpty - 10,
        "ElectricCharge",
      );
      /* Ten seconds before the craft is empty it holds 3 units, and so does the run, flown once for the player and never for a reading. */
      expect(nominal).toBeCloseTo(3, 1);
      expect(predictions - flown).toBe(1);
    } finally {
      clearPredictionModels();
    }
  }, 30_000);

  it("takes up the rate a full store drains at once it has left full, and does not fly every few readings for it", async () => {
    /* The run has the craft make what it draws. The game holds the charge full for a minute, then draws 0.9 a second more, read once a second. */
    const rows = [
      powerRow("light", -0.2, false),
      powerRow("generator", 0.2, false),
    ];
    mount();
    hear({ craft: poweredCraft(rows, 955, 955) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const heardAt = async (at: number, charge: number) => {
      h.say("vessel.orbit", orbitAtTime(at), at);
      h.say(
        "vessel.parts",
        poweredCraft(rows, charge, 955)["vessel.parts"],
        at,
      );
      await landed();
    };
    for (let at = UT + 1; at <= UT + 60; at++) await heardAt(at, 955);
    const flown = predictions;
    for (let at = UT + 61; at <= UT + 160; at++)
      await heardAt(at, 955 - 0.9 * (at - UT - 60));
    /* One flight for the charge read off the run, and one more once enough readings lie clear of full to tell the rate. */
    expect(predictions - flown).toBeLessThanOrEqual(3);
    const run = liveRunNow();
    const from = run?.startUt ?? 0;
    expect(
      ((run?.storeAt?.(from + 100, "ElectricCharge") ?? 0) -
        (run?.storeAt?.(from, "ElectricCharge") ?? 0)) /
        100,
    ).toBeCloseTo(-0.9, 2);
  }, 60_000);

  it("takes up the whole rate a draining store is off a run that fills it, though the run holds it full a moment after its start", async () => {
    /* The run has the craft make 3 a second more than it draws, which fills the charge within two seconds of any start. The game holds the charge full for a minute, then draws 0.07 a second, read once a second. */
    const rows = [
      powerRow("light", -0.2, false),
      powerRow("generator", 3.2, false),
    ];
    mount();
    hear({ craft: poweredCraft(rows, 955, 955) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const heardAt = async (at: number, charge: number) => {
      h.say("vessel.orbit", orbitAtTime(at), at);
      h.say(
        "vessel.parts",
        poweredCraft(rows, charge, 955)["vessel.parts"],
        at,
      );
      await landed();
    };
    for (let at = UT + 1; at <= UT + 60; at++) await heardAt(at, 955);
    const flown = predictions;
    for (let at = UT + 61; at <= UT + 460; at++)
      await heardAt(at, 955 - 0.07 * (at - UT - 60));
    /* One flight for the charge read off the run, and one more once the run that followed has shown the rate it fills at. */
    expect(predictions - flown).toBeLessThanOrEqual(2);
    const run = liveRunNow();
    const from = run?.startUt ?? 0;
    expect(
      ((run?.storeAt?.(from + 100, "ElectricCharge") ?? 0) -
        (run?.storeAt?.(from, "ElectricCharge") ?? 0)) /
        100,
    ).toBeCloseTo(-0.07, 2);
  }, 60_000);

  it("flies once at the shadow for a craft whose panels the model has making charge the game does not", async () => {
    /* When the fixture's orbit enters the body's shadow, from a craft that only falls there: ten units at four a second. */
    mount();
    hear({
      craft: poweredCraft([
        powerRow("light", -4, false),
        powerRow("solarPanel", 5, true),
      ]),
    });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const dark = liveRunNow()?.events?.find(
      (e) => e.condition === "out-of-power",
    );
    if (!dark) throw new Error("no shadow on the fixture's orbit");
    const shadowAt = dark.ut - 2.5;
    stop();
    setLiveRun(undefined);
    h = hub();

    /* The model has the panels make 3.27 a second in sunlight against a draw of 0.07. The game drains the charge at 0.07 a second in sunlight and in shadow alike, read once a second from five minutes before the shadow. */
    const rows = [
      powerRow("light", -0.07, false),
      powerRow("solarPanel", 3.27, true),
    ];
    const from = Math.ceil(shadowAt - 300);
    const stored = (ut: number) => 900 - 0.07 * (ut - from);
    const orbit = craft()["vessel.orbit"] as Record<string, number>;
    const rate = Math.sqrt(orbit.mu / orbit.sma ** 3);
    const orbitAt = (ut: number) => ({
      ...orbit,
      epoch: ut,
      meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + rate * (ut - UT),
    });
    mount();
    hear(
      { craft: poweredCraft(rows, stored(from), 955), orbit: orbitAt(from) },
      from,
    );
    await until(() => expect(liveRunNow()?.startUt).toBe(from));
    const heardAt = async (at: number) => {
      h.say("vessel.orbit", orbitAt(at), at);
      h.say(
        "vessel.parts",
        poweredCraft(rows, stored(at), 955)["vessel.parts"],
        at,
      );
      await landed();
    };
    const begun = predictions;
    for (let at = from + 1; at <= shadowAt - 20; at++) await heardAt(at);
    /* One flight in sunlight, for the charge the run made and the game did not. */
    expect(predictions - begun).toBe(1);
    const sunlit = predictions;
    for (let at = Math.ceil(shadowAt - 20) + 1; at <= shadowAt + 120; at++)
      await heardAt(at);
    /* One flight in the shadow, where the run stops making what was taken off it. */
    expect(predictions - sunlit).toBe(1);
    const run = liveRunNow();
    const at = shadowAt + 120;
    expect(
      ((run?.storeAt?.(at, "ElectricCharge") ?? 0) -
        (run?.storeAt?.(at - 60, "ElectricCharge") ?? 0)) /
        60,
    ).toBeCloseTo(-0.07, 2);
  }, 60_000);

  it("flies no more than twice to take up the charge's rate and twice as each run is renewed, and not at every reading, for a model that draws less than the game does under warp", async () => {
    const rows = [powerRow("light", -0.2, false)];
    mount();
    hear({ craft: poweredCraft(rows, 1400, 1500) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    /* The game draws 0.3 a second where the model has 0.2; readings 100 game seconds apart, as at 1000x warp. */
    let readings = 0;
    for (let at = UT + 100; at <= UT + 3000; at += 100) {
      readings++;
      h.say("vessel.orbit", orbitAtTime(at), at);
      h.say(
        "vessel.parts",
        poweredCraft(rows, 1400 - 0.3 * (at - UT), 1500)["vessel.parts"],
        at,
      );
      await landed();
    }
    expect(readings).toBe(30);
    /* The readings pass the middle of a run twice, which is each time one flight from the orbit's reading there and one more for the charge read after it. */
    expect(predictions - flown).toBeLessThanOrEqual(6);
    /* The run now drains as the game does. */
    const run = liveRunNow();
    const from = run?.startUt ?? 0;
    expect(
      ((run?.storeAt?.(from + 100, "ElectricCharge") ?? 0) -
        (run?.storeAt?.(from, "ElectricCharge") ?? 0)) /
        100,
    ).toBeCloseTo(-0.3, 3);
  }, 60_000);

  it("keeps a rate it took up for a store across a change of SAS mode, which moves no store", async () => {
    const rows = [powerRow("light", -0.2, false)];
    mount();
    hear({ craft: poweredCraft(rows, 1400, 1500) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    /** The rate the run that stands moves the charge at over its first 20 seconds. */
    const drains = () => {
      const run = liveRunNow();
      const from = run?.startUt ?? 0;
      return (
        ((run?.storeAt?.(from + 20, "ElectricCharge") ?? 0) -
          (run?.storeAt?.(from, "ElectricCharge") ?? 0)) /
        20
      );
    };
    const read = async (at: number) => {
      h.say("vessel.orbit", orbitAtTime(at), at);
      h.say(
        "vessel.parts",
        poweredCraft(rows, 1400 - 0.3 * (at - UT), 1500)["vessel.parts"],
        at,
      );
      await landed();
    };
    /* The game draws 0.3 a second where the model has 0.2, and the run takes that up. */
    for (let at = UT + 20; at <= UT + 600; at += 20) await read(at);
    expect(drains()).toBeCloseTo(-0.3, 3);
    h.say("vessel.control", control({ sasMode: SasMode.Retrograde }), UT + 600);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 600));
    await landed();
    const flown = predictions;
    expect(drains()).toBeCloseTo(-0.3, 3);
    for (let at = UT + 620; at <= UT + 1200; at += 20) await read(at);
    expect(predictions - flown).toBe(0);
  }, 60_000);

  it("drops a rate it took up for a store while coasting once the player opens the throttle", async () => {
    const rows = [powerRow("light", -0.2, false)];
    mount();
    hear({ craft: poweredCraft(rows, 1400, 1500) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    /** The rate the run that stands moves the charge at over its first 20 seconds. */
    const drains = () => {
      const run = liveRunNow();
      const from = run?.startUt ?? 0;
      return (
        ((run?.storeAt?.(from + 20, "ElectricCharge") ?? 0) -
          (run?.storeAt?.(from, "ElectricCharge") ?? 0)) /
        20
      );
    };
    /* The game draws 0.3 a second where the model has 0.2, and the run takes that up. */
    for (let at = UT + 20; at <= UT + 600; at += 20) {
      h.say("vessel.orbit", orbitAtTime(at), at);
      h.say(
        "vessel.parts",
        poweredCraft(rows, 1400 - 0.3 * (at - UT), 1500)["vessel.parts"],
        at,
      );
      await landed();
    }
    expect(drains()).toBeCloseTo(-0.3, 3);
    /* A burn is another kind of flight, and what drew the charge on the coast says nothing of it: the run is flown as the models have the craft. */
    h.say("vessel.control", control({ throttle: 0.5 }), UT + 600);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 600));
    expect(drains()).toBeCloseTo(-0.2, 3);
  }, 60_000);

  it.each([
    { to: "before the run that stands began", back: 1_000 },
    { to: "after the run that stands began", back: 100 },
  ])("takes up the rate a store drains at after a quickload to $to, and nothing of the time undone", async ({
    back,
  }) => {
    const rows = [powerRow("light", -0.2, false)];
    mount();
    hear({ craft: poweredCraft(rows, 1400, 1500) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const read = async (at: number, amount: number) => {
      h.say("vessel.orbit", orbitAtTime(at), at);
      h.say(
        "vessel.parts",
        poweredCraft(rows, amount, 1500)["vessel.parts"],
        at,
      );
      await landed();
    };
    /* The game draws 0.3 a second where the model has 0.2. */
    for (let at = UT + 5; at <= UT + 300; at += 5)
      await read(at, 1400 - 0.3 * (at - UT));
    /* From the quicksave on the game draws 0.2, as the model has it, for less time than was undone. */
    const loaded = UT + 300 - back;
    for (let at = loaded; at < loaded + back; at += 5)
      await read(at, 1400 - 0.2 * (at - loaded));
    h.say(
      "vessel.control",
      control({ sasMode: SasMode.Retrograde }),
      loaded + back,
    );
    await until(() =>
      expect(liveRunNow()?.startUt).toBeGreaterThanOrEqual(loaded + back - 5),
    );
    await landed();
    const run = liveRunNow();
    const from = run?.startUt ?? 0;
    expect(
      ((run?.storeAt?.(from + 20, "ElectricCharge") ?? 0) -
        (run?.storeAt?.(from, "ElectricCharge") ?? 0)) /
        20,
    ).toBeCloseTo(-0.2, 3);
  }, 60_000);

  it("drops a rate it took up for a store once the game stops moving the store at it", async () => {
    const rows = [powerRow("light", -0.2, false)];
    mount();
    hear({ craft: poweredCraft(rows, 1400, 1500) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    /** The rate the run that stands moves the charge at over its first 20 seconds. */
    const drains = () => {
      const run = liveRunNow();
      const from = run?.startUt ?? 0;
      return (
        ((run?.storeAt?.(from + 20, "ElectricCharge") ?? 0) -
          (run?.storeAt?.(from, "ElectricCharge") ?? 0)) /
        20
      );
    };
    const read = async (at: number, amount: number) => {
      h.say("vessel.orbit", orbitAtTime(at), at);
      h.say(
        "vessel.parts",
        poweredCraft(rows, amount, 1500)["vessel.parts"],
        at,
      );
      await landed();
    };
    /* The game draws 0.3 a second where the model has 0.2, for 600 seconds, and the run takes that up. */
    for (let at = UT + 20; at <= UT + 600; at += 20)
      await read(at, 1400 - 0.3 * (at - UT));
    expect(drains()).toBeCloseTo(-0.3, 3);
    const flown = predictions;
    /* What drew the other 0.1 stops: the game draws 0.2 from here on, as the model has it, to short of the middle of the run that stands. */
    for (let at = UT + 620; at <= UT + 1000; at += 20)
      await read(at, 1220 - 0.2 * (at - UT - 600));
    expect(drains()).toBeCloseTo(-0.2, 3);
    /* The run before lay some way from the store too, so the store is off this run once it lies further from it than that and 7.5 units more, 200 seconds after the change. The run is flown once for it, at the rate the readings since the change show. */
    expect(liveRunNow()?.startUt).toBe(UT + 800);
    expect(predictions - flown).toBe(1);
  }, 60_000);

  describe("for a craft whose charge hardly falls", () => {
    /* A crewed pod and a script computer: 55 units, and a wheel that draws 0.24 a second for each axis fully worked. The computer draws 0.04 a second while a script runs flat out and 0.0002 while it waits. */
    const CAPACITY = 55;
    const BUSY = 0.04;
    const IDLE = 0.0002;
    const WHEEL = 0.24;
    const rows = [
      { ...powerRow("reactionWheel", -WHEEL, false), demand: "steering" },
    ];
    const outNow = () =>
      liveRunNow()?.events?.find((e) => e.condition === "out-of-power")?.ut;
    const begin = async (charge: number) => {
      mount();
      hear({ craft: poweredCraft(rows, charge, CAPACITY) });
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    };
    const read = async (at: number, charge: number, worked = 0) => {
      h.say("vessel.control", control({ pitch: worked }), at);
      h.say("vessel.orbit", orbitAtTime(at), at);
      h.say(
        "vessel.parts",
        poweredCraft(rows, charge, CAPACITY)["vessel.parts"],
        at,
      );
      await landed();
    };

    /** The charge the run that stands has at `at`. */
    const modelled = (at: number) =>
      liveRunNow()?.storeAt?.(at, "ElectricCharge") ?? Number.NaN;

    it("lets go of a rate the store drained at before it was filled, once the store stays near full", async () => {
      await begin(50);
      for (let at = UT + 5; at <= UT + 60; at += 5)
        await read(at, 50 - BUSY * (at - UT));
      expect(outNow()).toBeDefined();
      /* Filled, and then a loss of contact five minutes into the drain a craft was recorded at, 54.99 units down to 54.68 over 1547 seconds. */
      const filled = UT + 65;
      const stored = (at: number) => 54.99 - IDLE * (at - filled);
      for (let at = filled; at <= filled + 300; at += 50)
        await read(at, stored(at));
      expect(outNow()).toBeUndefined();
      expect(modelled(filled + 1547)).toBeCloseTo(54.68, 1);
    }, 60_000);

    it("lets go of a drain for a store that stays full to the brim", async () => {
      await begin(50);
      for (let at = UT + 5; at <= UT + 60; at += 5)
        await read(at, 50 - BUSY * (at - UT));
      for (let at = UT + 65; at <= UT + 365; at += 50) await read(at, CAPACITY);
      expect(outNow()).toBeUndefined();
      expect(modelled(UT + 1500)).toBeCloseTo(CAPACITY, 2);
    }, 60_000);

    it.each([
      { load: 0, span: 1500, of: "nothing else drawing" },
      { load: BUSY, span: 300, of: "a steady 0.04 a second on top" },
    ])("drains a craft that holds its attitude in pulses as the game does, with $of", async ({
      load,
      span,
    }) => {
      /* The wheels are worked for a moment every half minute, which comes to the recorded drain. */
      const stored = (at: number) =>
        50 - load * (at - UT) - Math.floor((at - UT) / 30) * 30 * IDLE;
      await begin(50);
      for (let at = UT + 2; at <= UT + span; at += 2)
        await read(at, stored(at), (at - UT) % 30 === 0 ? 0.0125 : 0);
      const now = UT + span;
      /* A quarter of an hour on with no more readings, as in a loss of contact. */
      const drain = load + IDLE;
      expect(modelled(now + 900)).toBeGreaterThan(
        stored(now) - drain * 900 - 0.5,
      );
      expect(modelled(now + 900)).toBeLessThan(stored(now) - load * 900 + 0.5);
      if (load === 0) return expect(outNow()).toBeUndefined();
      const emptyAt = now + stored(now) / drain;
      expect(Math.abs((outNow() ?? 0) - emptyAt)).toBeLessThan(15);
    }, 120_000);

    it("does not carry the draw of a hard turn past the turn", async () => {
      await begin(50);
      for (let at = UT + 2; at <= UT + 60; at += 2)
        await read(at, 50 - IDLE * (at - UT));
      /* Twenty seconds with two axes hard over, and contact lost before the turn ends. */
      const from = UT + 60;
      for (let at = from + 2; at <= from + 20; at += 2)
        await read(at, 49.988 - 2 * WHEEL * (at - from), 2);
      expect(outNow()).toBeUndefined();
      expect(modelled(from + 20)).toBeCloseTo(40.4, 0);
      expect(modelled(from + 900)).toBeGreaterThan(40);
    }, 60_000);

    it("gives no time to empty through a long turn, nor once the craft is still again, where it was still for longer before", async () => {
      await begin(CAPACITY);
      for (let at = UT + 8; at <= UT + 240; at += 8)
        await read(at, 54.95, 0.0001);
      /* A recorded turn: SAS swings a craft from one hard yaw to the other for two minutes, with the wheels eased between them. */
      const swing = [1, 1, 0.3];
      let left = 54.95;
      let worked = 0;
      const times: (number | undefined)[] = [];
      for (let i = 0; i < 116; i++) {
        left -= WHEEL * worked;
        worked = swing[i % swing.length];
        await read(UT + 241 + i, left, worked);
        times.push(outNow());
      }
      left -= WHEEL * worked;
      for (let at = UT + 357; at <= UT + 477; at += 8) {
        await read(at, left);
        times.push(outNow());
      }
      expect(times.filter((ut) => ut !== undefined)).toEqual([]);
    }, 60_000);

    it("lets go of the draw of a ten minute turn within seconds of the craft going still, with contact lost a minute later", async () => {
      await begin(50);
      const swing = [0.4, 0.4, 0.1];
      let left = 50;
      let worked = 0;
      for (let i = 1; i <= 600; i++) {
        left -= WHEEL * worked;
        worked = swing[i % swing.length];
        await read(UT + i, left, worked);
      }
      expect(outNow()).toBeDefined();
      left -= WHEEL * worked;
      const still = UT + 601;
      await read(still, left);
      /* Nothing the craft holds or does changes from here, so only its orbit goes on being read. */
      const times: [number, number | undefined][] = [];
      for (let at = still + 1; at <= still + 60; at++) {
        h.say("vessel.orbit", orbitAtTime(at), at);
        await landed();
        times.push([at - still, outNow()]);
      }
      expect(times.filter(([after, ut]) => after > 12 && ut)).toEqual([]);
      expect(modelled(still + 960)).toBeCloseTo(left, 0);
    }, 60_000);

    it("keeps its time for a craft worked in pulses with rests as long as SAS leaves", async () => {
      await begin(50);
      let left = 50;
      let worked = 0;
      const known: boolean[] = [];
      for (let i = 1; i <= 300; i++) {
        left -= WHEEL * worked;
        /* Eleven seconds worked and nine at rest. */
        worked = i % 20 < 11 ? 0.3 : 0;
        await read(UT + i, left, worked);
        known.push(outNow() !== undefined);
      }
      const changes = known.filter((x, i) => i > 0 && x !== known[i - 1]);
      expect(changes).toEqual([true]);
    }, 60_000);

    it("takes up a load that starts during a turn, and not the turn", async () => {
      await begin(50);
      for (let at = UT + 2; at <= UT + 60; at += 2) await read(at, 50);
      /* A draw of 0.1 a second starts as the craft begins to turn. */
      const from = UT + 60;
      for (let at = from + 2; at <= from + 20; at += 2)
        await read(at, 50 - (WHEEL + 0.1) * (at - from), 1);
      const left = 50 - (WHEEL + 0.1) * 20;
      expect(Math.abs((outNow() ?? 0) - (from + 20 + left / 0.1))).toBeLessThan(
        40,
      );
    }, 60_000);

    it("counts the wheels in full where they are worked without a break", async () => {
      await begin(50);
      const drain = WHEEL * 0.5;
      for (let at = UT + 2; at <= UT + 120; at += 2)
        await read(at, 50 - drain * (at - UT), 0.5);
      expect(Math.abs((outNow() ?? 0) - (UT + 50 / drain))).toBeLessThan(5);
    }, 60_000);

    it("takes up a new draw at once while the wheels are idle", async () => {
      await begin(50);
      for (let at = UT + 2; at <= UT + 20; at += 2)
        await read(at, 50 - 0.5 * (at - UT));
      expect(Math.abs((outNow() ?? 0) - (UT + 100))).toBeLessThan(5);
    }, 60_000);

    it("shows when the charge runs out soon after a load starts on a full store", async () => {
      await begin(CAPACITY);
      for (let at = UT + 5; at <= UT + 60; at += 5) await read(at, CAPACITY);
      expect(outNow()).toBeUndefined();
      const from = UT + 60;
      for (let at = from + 2; at <= from + 30; at += 2)
        await read(at, CAPACITY - BUSY * (at - from));
      expect(Math.abs((outNow() ?? 0) - (from + CAPACITY / BUSY))).toBeLessThan(
        20,
      );
    }, 60_000);

    it("shows when the charge runs out at once for a light turned on with the store full", async () => {
      await begin(CAPACITY);
      for (let at = UT + 5; at <= UT + 60; at += 5) await read(at, CAPACITY);
      const lit = [...rows, powerRow("light", -BUSY, false)];
      const from = UT + 60;
      h.say(
        "vessel.flightModel",
        poweredCraft(lit, CAPACITY, CAPACITY)["vessel.flightModel"],
        from + 1,
      );
      for (let at = from + 2; at <= from + 6; at += 2)
        await read(at, CAPACITY - BUSY * (at - from));
      expect(Math.abs((outNow() ?? 0) - (from + CAPACITY / BUSY))).toBeLessThan(
        5,
      );
    }, 60_000);

    it("lets go of a drain a model states and the game does not make, for a store near full", async () => {
      const wire = poweredCraft(rows, CAPACITY, CAPACITY);
      const partId = wire["vessel.parts"].parts[0].id;
      clearPredictionModels();
      registerPredictionModel({
        id: "test.computer",
        deps: [],
        build: () => ({
          id: "test.computer",
          resources: [{ partId, resource: "ElectricCharge", perSecond: -BUSY }],
        }),
      });
      try {
        await begin(54.99);
        expect(outNow()).toBeDefined();
        const stored = (at: number) => 54.99 - IDLE * (at - UT);
        for (let at = UT + 1; at <= UT + 60; at++) await read(at, stored(at));
        expect(outNow()).toBeUndefined();
        expect(modelled(UT + 1547)).toBeCloseTo(54.68, 1);
      } finally {
        clearPredictionModels();
      }
    }, 60_000);

    it("has a probe core with no sun run out when it does", async () => {
      const probe = [powerRow("command", -0.03, false), ...rows];
      mount();
      hear({ craft: poweredCraft(probe, 54.9, CAPACITY) });
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      for (let at = UT + 5; at <= UT + 300; at += 5) {
        h.say("vessel.orbit", orbitAtTime(at), at);
        h.say(
          "vessel.parts",
          poweredCraft(probe, 54.9 - 0.03 * (at - UT), CAPACITY)[
            "vessel.parts"
          ],
          at,
        );
        await landed();
      }
      expect(Math.abs((outNow() ?? 0) - (UT + 54.9 / 0.03))).toBeLessThan(10);
    }, 60_000);
  });

  describe("with one reading outside what the run gives", () => {
    /** Readings of the craft's flight and orbit at `at`: where the run has it, but for a speed `faster` and a place `further` round the orbit, in metres. */
    const read = (at: number, { faster = 0, further = 0 } = {}) => {
      const along = liveRunNow()?.stateAt(at);
      if (!along) throw new Error("no run stands at the reading");
      const orbit = orbitAtTime(at);
      h.say(
        "vessel.flight",
        {
          ...FLIGHT,
          altitudeAsl: along.altitudeAsl,
          altitudeAslCentreOfMass: along.altitudeAsl,
          altitudeTerrain: along.altitudeAsl,
          orbitalSpeed: along.orbitalSpeed + faster,
        },
        at,
      );
      h.say(
        "vessel.orbit",
        {
          ...orbit,
          meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + further / orbit.sma,
        },
        at,
      );
    };
    /** Mounts the controller and hears readings `every` game seconds apart that agree with the run, then returns the time of the next and the flights so far. */
    const settled = async (every: number) => {
      mount();
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      let at = UT;
      for (let i = 0; i < 4; i++) {
        at += every;
        read(at);
        await landed();
      }
      return { next: at + every, flown: predictions };
    };

    it("flies again at once for a craft read 20 m/s faster than the run has it", async () => {
      const { next, flown } = await settled(1);
      read(next, { faster: 20 });
      await until(() => expect(predictions).toBe(flown + 1));
    });

    it("flies again at once for a craft read 20 m/s faster than the run has it under warp, with readings 100 game seconds apart", async () => {
      const { next, flown } = await settled(100);
      read(next, { faster: 20 });
      await until(() => expect(predictions).toBe(flown + 1));
    });

    it("flies again at once for a craft read further round its orbit than it travels between two readings", async () => {
      const { next, flown } = await settled(1);
      read(next, { further: 50_000 });
      await until(() => expect(predictions).toBe(flown + 1));
    });

    it("waits for a second reading of a craft read 50 m further round its orbit, where it is a fiftieth of a second later", async () => {
      const { next, flown } = await settled(1);
      read(next, { further: 50 });
      await landed();
      expect(predictions).toBe(flown);
      read(next + 1, { further: 50 });
      await until(() => expect(predictions).toBe(flown + 1));
    });

    it("flies no run for a single reading of a craft 50 m further round its orbit, with the next back where the run has it", async () => {
      const { next, flown } = await settled(1);
      read(next, { further: 50 });
      await landed();
      for (let i = 1; i <= 4; i++) {
        read(next + i);
        await landed();
      }
      expect(predictions).toBe(flown);
    });
  });

  it("flies again for a second transfer of data into a lab, no larger than the first", async () => {
    registerLabModel();
    const id = firstPart();
    const lab = (held: number, science = 3) => ({
      partId: id,
      partName: "Mobile Processing Lab",
      dataStored: value("Mit", held),
      dataStorage: value("Mit", 750),
      storedScience: value("science", science),
      scienceCap: value("science", 500),
      scienceRatePerMit: value("science/day", 216),
      scienceYield: value("1", 5),
      producing: true,
    });
    mount();
    h.say("science.lab", [lab(100)]);
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const reading = (extra: number, at: number) => {
      const modelled = liveRunNow()?.storeAt?.(at, labDataStore(id)) ?? 0;
      const science = liveRunNow()?.storeAt?.(at, labScienceStore(id)) ?? 3;
      h.say("vessel.orbit", orbitAtTime(at), at);
      h.say("science.lab", [lab(modelled + extra, science)], at);
    };
    /* The first transfer, as the existing test has it. */
    reading(0, UT + 50);
    let flown = predictions;
    reading(200, UT + 100);
    await until(() => expect(predictions).toBeGreaterThan(flown));
    await landed();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 100));
    await landed();
    /* The player moves 150 Mit in, less than the first time, as long after the restart as the first came after the mount. */
    reading(0, UT + 150);
    await landed();
    flown = predictions;
    reading(150, UT + 200);
    for (let at = UT + 210; at <= UT + 300; at += 10) {
      reading(0, at);
      await landed();
    }
    await landed();
    expect(predictions).toBeGreaterThan(flown);
  }, 30_000);

  it("flies again for an amount a model states once, which jumps while a run is being flown", async () => {
    const core = firstPart();
    clearPredictionModels();
    registerPredictionModel({
      id: "test.waiting",
      deps: ["test.waiting"],
      build: (topics: Record<string, unknown>) => {
        const amount = topics["test.waiting"];
        if (typeof amount !== "number") return undefined;
        return {
          id: "test.waiting",
          stores: [{ resource: "_waiting", capacity: 1e6, amount }],
          resources: [{ partId: core, resource: "_waiting", perSecond: -1 }],
        };
      },
    } as never);
    try {
      mount();
      h.say("test.waiting", 500);
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await landed();
      holding = [];
      /* The player turns SAS to another mode, which flies again from UT+10. */
      h.say("vessel.orbit", orbitAtTime(UT + 10), UT + 10);
      h.say(
        "vessel.control",
        control({ sasMode: SasMode.StabilityAssist }),
        UT + 10,
      );
      /* While that flight is in the air, the mod reports the jump, once. */
      h.say("vessel.orbit", orbitAtTime(UT + 20), UT + 20);
      h.say("test.waiting", 4480, UT + 20);
      landAll();
      for (let at = UT + 22; at <= UT + 120; at += 2) {
        h.say("vessel.orbit", orbitAtTime(at), at);
        await landed();
      }
      await landed();
      const run = liveRunNow();
      expect(run?.storeAt?.(UT + 120, "_waiting")).toBeGreaterThan(4000);
    } finally {
      clearPredictionModels();
    }
  }, 30_000);
  it("flies again with a figure a model has newly read once the store departs from the run, and holds after", async () => {
    const rows = [powerRow("light", -0.04, false)];
    const wire = poweredCraft(rows, 9000, 10000);
    const core = wire["vessel.parts"].parts[0].id;
    clearPredictionModels();
    registerPredictionModel({
      id: "test.setting",
      deps: ["test.setting"],
      build: (topics: Record<string, unknown>) => {
        const draw = topics["test.setting"];
        if (typeof draw !== "number") return undefined;
        return {
          id: "test.setting",
          resources: [
            { partId: core, resource: "ElectricCharge", perSecond: -draw },
          ],
        };
      },
    } as never);
    try {
      mount();
      h.say("test.setting", 0.25);
      hear({ craft: wire });
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await landed();
      const flown = predictions;
      /* A draw the model reads goes from 0.25 to 0.75 a second, and the game drains the craft by as much more. */
      const charge = (at: number) => 9000 - 0.29 - 0.79 * (at - UT - 1);
      const reading = (at: number) => {
        h.say("vessel.orbit", orbitAtTime(at), at);
        h.say("test.setting", 0.75, at);
        h.say(
          "vessel.parts",
          poweredCraft(rows, charge(at), 10000)["vessel.parts"],
          at,
        );
      };
      h.say("test.setting", 0.75, UT + 1);
      await landed();
      /* The figure moving is not itself a change: the run stands until the readings leave it. */
      expect(predictions).toBe(flown);
      for (let at = UT + 2; at <= UT + 130; at += 2) {
        reading(at);
        await landed();
      }
      await until(() => expect(predictions).toBe(flown + 1));
      await landed();
      /* The new run draws what the model now reads, with nothing added from the readings. */
      const run = liveRunNow();
      const from = run?.startUt ?? 0;
      expect(
        ((run?.storeAt?.(from + 100, "ElectricCharge") ?? 0) -
          (run?.storeAt?.(from, "ElectricCharge") ?? 0)) /
          100,
      ).toBeCloseTo(-0.79, 3);
      for (let at = UT + 132; at <= UT + 400; at += 2) {
        reading(at);
        await landed();
      }
      await landed();
      expect(predictions).toBe(flown + 1);
    } finally {
      clearPredictionModels();
    }
  }, 30_000);
});

describe("the live run's controller, where the craft departs from the run by a force nothing models", () => {
  let because: string[];
  const heardLog = {
    send(entries: readonly { message: string; context?: unknown }[]) {
      for (const entry of entries) {
        if (!entry.message.endsWith("flight started")) continue;
        const context = entry.context;
        if (typeof context !== "object" || context === null) continue;
        if (!("because" in context)) continue;
        if (typeof context.because === "string") because.push(context.because);
      }
    },
  };
  beforeEach(() => {
    because = [];
    logger.setEnabled(true);
    logger.addTransport(heardLog as never);
  });
  afterEach(() => {
    logger.removeTransport(heardLog as never);
    logger.setEnabled(false);
  });
  /** How many times the forecast has restarted because the craft lay off it. */
  const departures = () =>
    because.filter((b) => b.endsWith("outside the spread")).length;

  const degrees = 180 / Math.PI;
  type Reading = {
    orbit: Record<string, number>;
    flight: Record<string, number>;
  };
  type Truth = (at: number) => Reading;

  /** The orbit a reading gives, as the place on it is worked out from. */
  const orbitOf = (read: Record<string, number>) => ({
    sma: read.sma,
    ecc: read.ecc,
    inc: read.inc,
    lan: read.lan,
    argPe: read.argPe,
    meanAnomalyAtEpoch: read.meanAnomalyAtEpoch,
    epoch: read.epoch,
    mu: read.mu,
  });

  /** Where a craft on `orbit` is at the orbit's own epoch, and how fast it moves. */
  const placeOn = (orbit: Parameters<typeof stateAtEpoch>[0]) => {
    const place = stateAtEpoch(orbit);
    if (!place) throw new Error("the orbit gives no place");
    return place;
  };

  /** What the game reads of a craft at `pos` moving at `vel` about the test craft's body. */
  const readingOf = (
    pos: readonly [number, number, number],
    vel: readonly [number, number, number],
    at: number,
  ): Reading => {
    const orbit = orbitAtTime(at);
    const read = elementsFromState(
      { position: [...pos], velocity: [...vel] },
      orbit.mu,
      at,
    );
    const altitude = Math.hypot(...pos) - KERBIN_RADIUS;
    return {
      orbit: {
        ...orbit,
        sma: read.sma,
        ecc: read.ecc,
        inc: read.inc * degrees,
        lan: read.lan * degrees,
        argPe: read.argPe * degrees,
        meanAnomalyAtEpoch: read.meanAnomalyAtEpoch,
        epoch: at,
      },
      flight: {
        ...FLIGHT,
        altitudeAsl: altitude,
        altitudeAslCentreOfMass: altitude,
        altitudeTerrain: altitude,
        orbitalSpeed: Math.hypot(...vel),
      },
    };
  };

  /** The craft on the orbit it was built on, pushed along the way it began moving at `accel` m/s² from `from`. */
  const pushed = (accel: number, from: number): Truth => {
    const start = placeOn(orbitOf(orbitAtTime(UT)));
    const fast = Math.hypot(...start.vel);
    return (at) => {
      const there = placeOn(orbitOf(orbitAtTime(at)));
      const pushedFor = Math.max(0, at - from);
      const moved = (0.5 * accel * pushedFor ** 2) / fast;
      const faster = (accel * pushedFor) / fast;
      return readingOf(
        [
          there.pos[0] + moved * start.vel[0],
          there.pos[1] + moved * start.vel[1],
          there.pos[2] + moved * start.vel[2],
        ],
        [
          there.vel[0] + faster * start.vel[0],
          there.vel[1] + faster * start.vel[1],
          there.vel[2] + faster * start.vel[2],
        ],
        at,
      );
    };
  };

  /** The craft where the run that stands now puts it, and from `kickAt` on the orbit it has once it moves `kick` m/s faster there. */
  const kicked = (kickAt: number, kick: number): Truth => {
    const run = liveRunNow();
    const before = run?.stateAt(kickAt);
    if (!run || !before) throw new Error("no run stands at the kick");
    const there = placeOn({ ...before, epoch: kickAt });
    const more = 1 + kick / Math.hypot(...there.vel);
    const after = readingOf(
      there.pos,
      [there.vel[0] * more, there.vel[1] * more, there.vel[2] * more],
      kickAt,
    ).orbit;
    const rate = Math.sqrt(after.mu / after.sma ** 3);
    return (at) => {
      const on =
        at < kickAt
          ? run.stateAt(at)
          : {
              ...orbitOf(after),
              meanAnomalyAtEpoch:
                after.meanAnomalyAtEpoch + rate * (at - kickAt),
            };
      if (!on) throw new Error("no run stands at the reading");
      const placed = placeOn({ ...on, epoch: at });
      return readingOf(placed.pos, placed.vel, at);
    };
  };

  const say = ({ orbit, flight }: Reading, at: number) => {
    h.say("vessel.flight", flight, at);
    h.say("vessel.orbit", orbit, at);
  };

  const readTo = async (truth: Truth, from: number, to: number, every = 2) => {
    for (let at = from; at <= to; at += every) {
      say(truth(at), at);
      await landed();
    }
    await landed();
  };

  /** How far the run that stands lies from `truth` at `at`, in speed. */
  const speedOff = (truth: Truth, at: number) => {
    const state = liveRunNow()?.stateAt(at);
    if (!state) throw new Error("no run stands at the reading");
    return Math.abs(truth(at).flight.orbitalSpeed - state.orbitalSpeed);
  };

  it("keeps the forecast beside a craft that a thrust pushes from the first reading of a session", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const truth = pushed(0.2, UT);
    for (let to = UT + 100; to <= UT + 300; to += 100) {
      await readTo(truth, to - 98, to);
      /* The run restarts at every second reading and takes a few readings to fly, so it is never more than 25 s behind a push of 0.2 m/s². */
      expect(speedOff(truth, to)).toBeLessThan(5);
    }
    expect(departures()).toBeGreaterThan(30);
  }, 60_000);

  it("keeps the forecast beside a craft that a thrust pushes for ten minutes after a coast it measured", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    await readTo(pushed(0, UT), UT + 2, UT + 40);
    expect(departures()).toBe(0);
    /* The SAS mode changes, which starts a run at once, and the thrust begins with it. */
    const truth = pushed(0.2, UT + 42);
    say(truth(UT + 42), UT + 42);
    h.say("vessel.control", control({ sasMode: SasMode.Retrograde }), UT + 42);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 42));
    for (let to = UT + 100; to <= UT + 600; to += 100) {
      await readTo(truth, Math.max(UT + 44, to - 98), to);
      expect(liveRunNow()?.startUt).toBeGreaterThanOrEqual(to - 12);
      expect(speedOff(truth, to)).toBeLessThan(5);
    }
  }, 120_000);

  it.each([
    ["after eleven minutes of a thrust nothing models", 0.2],
    ["after eleven minutes of coasting", 0],
  ])(
    "restarts the forecast at once when the craft is kicked 5 m/s faster %s",
    async (_, accel) => {
      mount();
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      await readTo(pushed(0, UT), UT + 2, UT + 40);
      const truth = pushed(accel, UT + 42);
      h.say(
        "vessel.control",
        control({ sasMode: SasMode.Retrograde }),
        UT + 42,
      );
      await readTo(truth, UT + 42, UT + 700);
      /* The push stops and the SAS mode changes back, which starts a run from the craft as it is. */
      say(truth(UT + 702), UT + 702);
      h.say("vessel.control", control(), UT + 702);
      await until(() => expect(liveRunNow()?.startUt).toBe(UT + 702));
      await landed();
      const kickAt = UT + 760;
      const coast = kicked(kickAt, 5);
      const before = departures();
      await readTo(coast, UT + 704, kickAt - 2);
      expect(departures()).toBe(before);
      await readTo(coast, kickAt, kickAt + 20);
      expect(liveRunNow()?.startUt).toBeGreaterThanOrEqual(kickAt);
      expect(liveRunNow()?.startUt).toBeLessThanOrEqual(kickAt + 6);
      expect(speedOff(coast, kickAt + 20)).toBeLessThan(0.05);
      /* The run from after the kick then stands: the coast that follows is on it. */
      const after = departures();
      await readTo(coast, kickAt + 22, kickAt + 300);
      expect(departures()).toBe(after);
    },
    120_000,
  );

  it("restarts the forecast each time the craft is read 5 km along its orbit from it 25 minutes later, as under warp", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    await readTo(pushed(0, UT), UT + 2, UT + 40);
    /** The craft's orbit read with the craft `ahead` metres further along it. */
    const ahead = async (at: number, metres: number) => {
      const orbit = orbitAtTime(at);
      h.say(
        "vessel.orbit",
        {
          ...orbit,
          meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + metres / orbit.sma,
        },
        at,
      );
      await landed();
    };
    for (const [minutes, metres] of [
      [25, 5_000],
      [50, 10_000],
      [75, 15_000],
    ]) {
      const before = departures();
      const at = UT + minutes * 60;
      await ahead(at, metres);
      await ahead(at + 100, metres);
      await until(() => expect(departures()).toBe(before + 1));
      await until(() => expect(liveRunNow()?.startUt).toBe(at + 100));
      /* The craft then coasts where it was read, and the run from that reading stands. */
      await ahead(at + 200, metres);
      await ahead(at + 300, metres);
      expect(departures()).toBe(before + 1);
    }
  }, 60_000);

  it.each([
    ["flies again at the game's own pace", 1, 1],
    [
      "lets the run stand under four times physics warp, whose steps are four times as long",
      4,
      0,
    ],
  ])("%s for a craft read three physics steps along its orbit from the run", async (_, warpRate, flights) => {
    mount();
    h.say("time.warp", { warpRate, warpMode: 1 });
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const before = departures();
    for (let at = UT + 10; at <= UT + 60; at += 10) {
      const orbit = orbitAtTime(at);
      const speed = liveRunNow()?.stateAt(at)?.orbitalSpeed;
      if (speed === undefined) throw new Error("no run stands at the reading");
      h.say(
        "vessel.orbit",
        {
          ...orbit,
          meanAnomalyAtEpoch:
            orbit.meanAnomalyAtEpoch + (speed * 0.06) / orbit.sma,
        },
        at,
      );
      await landed();
    }
    expect(departures() - before).toBe(flights);
  });

  it.each([
    ["just outside the least miss that counts", 0.02],
    ["inside it", 0.005],
  ])(
    "restarts the first run of a session when its speed reads 5 m/s off after one reading %s",
    async (_, first) => {
      mount();
      hear();
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const reading = (at: number, off: number) => {
        const state = liveRunNow()?.stateAt(at);
        if (!state) throw new Error("no run stands at the reading");
        h.say(
          "vessel.flight",
          {
            ...FLIGHT,
            altitudeAsl: state.altitudeAsl,
            altitudeAslCentreOfMass: state.altitudeAsl,
            altitudeTerrain: state.altitudeAsl,
            orbitalSpeed: state.orbitalSpeed + off,
          },
          at,
        );
        h.say("vessel.orbit", orbitAtTime(at), at);
      };
      reading(UT + 1, first);
      reading(UT + 2, 5);
      reading(UT + 3, 5);
      await until(() => expect(departures()).toBeGreaterThan(0));
      expect(liveRunNow()?.startUt).toBeLessThanOrEqual(UT + 3);
    },
    60_000,
  );

  it("flies again for a speed read 0.2 m/s off both a run and the run flown again from the same reading for a change of SAS", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const reading = async (at: number) => {
      const state = liveRunNow()?.stateAt(at);
      if (!state) throw new Error("no run stands at the reading");
      h.say(
        "vessel.flight",
        {
          ...FLIGHT,
          altitudeAsl: state.altitudeAsl,
          altitudeAslCentreOfMass: state.altitudeAsl,
          altitudeTerrain: state.altitudeAsl,
          orbitalSpeed: state.orbitalSpeed + 0.2,
        },
        at,
      );
      await landed();
    };
    /* One reading outside waits for a second. */
    await reading(UT + 100);
    const flown = predictions;
    h.say("vessel.control", control({ sas: false }), UT + 100);
    await until(() => expect(predictions).toBe(flown + 1));
    await landed();
    expect(liveRunNow()?.startUt).toBe(UT);
    /* The run flown again starts where the first did and misses as it did, which is no miss known from a run before. */
    await reading(UT + 100);
    await reading(UT + 101);
    /* The run is flown from the next reading of the orbit. */
    h.say("vessel.orbit", orbitAtTime(UT + 102), UT + 102);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 102));
    expect(predictions).toBe(flown + 2);
  }, 30_000);

  it("learns nothing of the altitude from readings whose speed lies outside the run, so the next run is flown again for an altitude twice as far off", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const reading = async (at: number, higher: number, faster: number) => {
      const state = liveRunNow()?.stateAt(at);
      if (!state) throw new Error("no run stands at the reading");
      h.say(
        "vessel.flight",
        {
          ...FLIGHT,
          altitudeAsl: state.altitudeAsl + higher,
          altitudeAslCentreOfMass: state.altitudeAsl + higher,
          altitudeTerrain: state.altitudeAsl + higher,
          orbitalSpeed: state.orbitalSpeed + faster,
        },
        at,
      );
      await landed();
    };
    const flown = predictions;
    /* The speed is outside at both readings. The altitude, 0.9 m off, is inside the least miss that counts. */
    await reading(UT + 100, 0.9, 0.2);
    await reading(UT + 101, 0.9, 0.2);
    h.say("vessel.orbit", orbitAtTime(UT + 102), UT + 102);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 102));
    await landed();
    expect(predictions).toBe(flown + 1);
    /* The altitude 1.8 m off the next run at the same lead is outside it, where a miss of 0.9 m learned from the last would have put it inside. */
    await reading(UT + 202, 1.8, 0);
    await reading(UT + 203, 1.8, 0);
    h.say("vessel.orbit", orbitAtTime(UT + 204), UT + 204);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 204));
    expect(predictions).toBe(flown + 2);
  }, 30_000);

  it("waits for a second reading where the first lies outside by less than the least miss that counts", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const reading = async (at: number, off: number) => {
      const state = liveRunNow()?.stateAt(at);
      if (!state) throw new Error("no run stands at the reading");
      h.say(
        "vessel.flight",
        {
          ...FLIGHT,
          altitudeAsl: state.altitudeAsl,
          altitudeAslCentreOfMass: state.altitudeAsl,
          altitudeTerrain: state.altitudeAsl,
          orbitalSpeed: state.orbitalSpeed + off,
        },
        at,
      );
      h.say("vessel.orbit", orbitAtTime(at), at);
      await landed();
    };
    await reading(UT + 1, 0);
    await reading(UT + 2, 0.015);
    expect(departures()).toBe(0);
    await reading(UT + 3, 0.015);
    await reading(UT + 4, 0.015);
    await until(() => expect(departures()).toBe(1));
  }, 60_000);

  it("waits for a second reading where the first lies outside by less than a reading a second out could", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const reading = async (at: number, off: number) => {
      const state = liveRunNow()?.stateAt(at);
      if (!state) throw new Error("no run stands at the reading");
      h.say(
        "vessel.flight",
        {
          ...FLIGHT,
          altitudeAsl: state.altitudeAsl,
          altitudeAslCentreOfMass: state.altitudeAsl,
          altitudeTerrain: state.altitudeAsl,
          orbitalSpeed: state.orbitalSpeed + off,
        },
        at,
      );
      h.say("vessel.orbit", orbitAtTime(at), at);
      await landed();
    };
    await reading(UT + 1, 0);
    /* A fifth of a metre a second is under what leaves a craft on this orbit a second out by the run's end. */
    await reading(UT + 2, 0.2);
    expect(departures()).toBe(0);
    await reading(UT + 3, 0.2);
    await until(() => expect(departures()).toBe(1));
  }, 60_000);
});

describe("a craft whose readings keep to one side of the run", () => {
  const deg = 180 / Math.PI;

  it("keeps the run of a landed craft whose speed is read 3 cm/s off it at every reading", async () => {
    mount(() => ({
      label: "terrain",
      heights: async (_b, p) => p.map(() => 0),
    }));
    const wire = craft();
    const identity = Object.assign({}, wire["vessel.identity"], {
      situation: Situation.Landed,
    });
    hear({ identity });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    for (let at = UT + 1; at <= UT + 120; at += 1) {
      const s = liveRunNow()?.stateAt(at);
      if (!s) throw new Error(`the run gives no state at ${at}`);
      h.say(
        "vessel.flight",
        {
          ...FLIGHT,
          altitudeAsl: s.altitudeAsl,
          altitudeAslCentreOfMass: s.altitudeAsl,
          altitudeTerrain: 0,
          orbitalSpeed: s.orbitalSpeed + 0.03,
        },
        at,
      );
      const there = stateAtEpoch({ ...s, epoch: at });
      if (!there) throw new Error("the run's orbit gives no place");
      const orbit = elementsFromState(
        { position: [...there.pos], velocity: [...there.vel] },
        s.mu,
        at,
      );
      h.say(
        "vessel.orbit",
        {
          ...wire["vessel.orbit"],
          sma: orbit.sma,
          ecc: orbit.ecc,
          inc: orbit.inc * deg,
          lan: orbit.lan * deg,
          argPe: orbit.argPe * deg,
          meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch,
          epoch: at,
        },
        at,
      );
      await landed();
    }
    await landed();
    expect(predictions - flown).toBeLessThanOrEqual(3);
  }, 60_000);

  it("keeps the run of a craft on the ground as the game calls it landed and flying by turns", async () => {
    mount(() => ({
      label: "terrain",
      heights: async (_b, p) => p.map(() => 0),
    }));
    const wire = craft();
    const standing = (situation: Situation) =>
      Object.assign({}, wire["vessel.identity"], { situation, onGround: true });
    hear({ identity: standing(Situation.Landed) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    for (let at = UT + 1; at <= UT + 20; at += 1) {
      h.say(
        "vessel.identity",
        standing(at % 2 ? Situation.SubOrbital : Situation.Landed),
        at,
      );
      await landed();
    }
    expect(predictions - flown).toBe(0);
  }, 60_000);

  /** Hears a landed craft for two minutes, a reading a second, with its speed read `shake` either side of the run's and its place `north` metres a second further north than the run has it. Gives the runs flown after the first. */
  const landedFor = async (shake: number, north: number) => {
    mount(() => ({
      label: "terrain",
      heights: async (_b, p) => p.map(() => 0),
    }));
    const wire = craft();
    const identity = Object.assign({}, wire["vessel.identity"], {
      situation: Situation.Landed,
    });
    hear({ identity });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    /* The first run keeps the craft where it stood, which the craft's travel is counted from. */
    const stood = liveRunNow();
    for (let at = UT + 1; at <= UT + 120; at += 1) {
      const s = stood?.stateAt(at);
      if (!s) throw new Error(`the run gives no state at ${at}`);
      h.say(
        "vessel.flight",
        {
          ...FLIGHT,
          altitudeAsl: s.altitudeAsl,
          altitudeAslCentreOfMass: s.altitudeAsl,
          altitudeTerrain: 0,
          orbitalSpeed: s.orbitalSpeed + (at % 2 ? shake : -shake),
        },
        at,
      );
      /* The run keeps a craft at rest at the place it states. The elements beside it are those of its last sample carried on, which have the craft falling. */
      if (!s.position || !s.velocity)
        throw new Error("the run states no place");
      const [x, y, z] = s.position;
      const orbit = elementsFromState(
        {
          position: [x, y, z + north * (at - UT)],
          velocity: [...s.velocity],
        },
        s.mu,
        at,
      );
      h.say(
        "vessel.orbit",
        {
          ...wire["vessel.orbit"],
          sma: orbit.sma,
          ecc: orbit.ecc,
          inc: orbit.inc * deg,
          lan: orbit.lan * deg,
          argPe: orbit.argPe * deg,
          meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch,
          epoch: at,
        },
        at,
      );
      await landed();
    }
    await landed();
    return predictions - flown;
  };

  it.each([
    0.3, 1, 3,
  ])("keeps the run of a landed craft whose speed is read to shake by %s m/s", async (shake) => {
    expect(await landedFor(shake, 0)).toBeLessThanOrEqual(3);
  }, 60_000);

  it("flies again for a landed craft that travels north at 8 m/s, which its speed does not show", async () => {
    const flown = await landedFor(0, 8);
    expect(flown).toBeGreaterThanOrEqual(1);
    expect(flown).toBeLessThanOrEqual(8);
  }, 60_000);
});

describe("readings further apart than a run reaches", () => {
  it("flies runs that reach past the next reading, and covers the first reading after they come close together again", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const reach = (liveRunNow()?.endUt ?? 0) - UT;
    expect(reach).toBeLessThan(5_000);
    const flown = predictions;
    let at = UT;
    let covered = 0;
    for (let i = 1; i <= 40; i++) {
      at += 5_000;
      h.say("vessel.orbit", orbitAtTime(at), at);
      await landed();
      if (liveRunNow()?.stateAt(at)) covered += 1;
    }
    /* The first reading falls past a run flown before the readings spread out, and each run after it reaches the next two. */
    expect(covered).toBeGreaterThanOrEqual(39);
    expect(predictions - flown).toBeLessThanOrEqual(21);
    at += 2;
    h.say("vessel.orbit", orbitAtTime(at), at);
    await landed();
    expect(liveRunNow()?.stateAt(at)).toBeDefined();
  }, 60_000);
});

describe("a craft at rest under warp", () => {
  it("flies again from each reading past the end of a landed craft's run, which ends after one turn of the body", async () => {
    mount(() => ({
      label: "terrain",
      heights: async (_b, p) => p.map(() => 0),
    }));
    const wire = craft();
    const identity = Object.assign({}, wire["vessel.identity"], {
      situation: Situation.Landed,
    });
    hear({ identity });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const stood = liveRunNow()?.stateAt(UT);
    if (!stood?.position || !stood.velocity) throw new Error("no place");
    let at = UT;
    let covered = 0;
    for (let i = 1; i <= 40; i++) {
      at += 5_000;
      /* The craft stays put on the turning body: its place turns with it. */
      const turn = (2 * Math.PI * (at - UT)) / 21_549.425;
      const [x, y, z] = stood.position;
      const [vx, vy, vz] = stood.velocity;
      const c = Math.cos(turn);
      const sn = Math.sin(turn);
      const o = elementsFromState(
        {
          position: [x * c - y * sn, x * sn + y * c, z],
          velocity: [vx * c - vy * sn, vx * sn + vy * c, vz],
        },
        stood.mu,
        at,
      );
      h.say(
        "vessel.orbit",
        {
          ...wire["vessel.orbit"],
          sma: o.sma,
          ecc: o.ecc,
          inc: (o.inc * 180) / Math.PI,
          lan: (o.lan * 180) / Math.PI,
          argPe: (o.argPe * 180) / Math.PI,
          meanAnomalyAtEpoch: o.meanAnomalyAtEpoch,
          epoch: at,
        },
        at,
      );
      await landed();
      if (liveRunNow()?.stateAt(at)) covered += 1;
    }
    expect(covered).toBeGreaterThanOrEqual(39);
  }, 60_000);
});

describe("a craft held up by something the run does not fly", () => {
  it("does not fly at every reading while each run ends a second after its start", async () => {
    const top = 660_000 * 1.2 - KERBIN_RADIUS;
    mount(() => ({
      label: "terrain",
      heights: async (_b, p) => p.map(() => top - 2),
    }));
    const falling = (at: number) => ({ ...FALLING(), epoch: at });
    hear({ orbit: falling(UT) });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const reach = (liveRunNow()?.endUt ?? 0) - UT;
    expect(reach).toBeLessThan(2);
    const flown = predictions;
    for (let at = UT + 1; at <= UT + 60; at += 1) {
      h.say("vessel.orbit", falling(at), at);
      await landed();
    }
    await landed();
    expect(predictions - flown).toBeLessThanOrEqual(12);
  }, 60_000);
});

/**
 * A craft coasting a 126 km orbit of Kerbin for two turns, as the game sent
 * it: read every second, then every ten as warp spaced the readings, with two
 * stretches of over 200 game seconds on the far side where no reading of the
 * craft came and the warp rate, which the ground knows, went on being heard.
 * The first stretch was passed at 100 times warp. Readings before the first
 * 1780 seconds are every tenth of those sent.
 */
describe("a craft coasting through blackouts under warp, as recorded", () => {
  /** Real seconds a flight took to land on the machine the recording was made on. */
  const FLIGHT_SECONDS = 4;
  /* Each reading is the seconds since the first, then the orbit's epoch in the same seconds, its size, eccentricity, inclination, ascending node, low point and mean anomaly at the epoch. */
  const orbitOf = (r: readonly number[]) => ({
    ...craft()["vessel.orbit"],
    mu: x100Blackout.mu,
    epoch: UT + r[1],
    sma: r[2],
    ecc: r[3],
    inc: r[4],
    lan: r[5],
    argPe: r[6],
    meanAnomalyAtEpoch: r[7],
  });

  it("has a run that reaches every instant heard, through each blackout and after it, with the craft on the orbit it was last read on", async () => {
    const [first, ...rest] = x100Blackout.readings;
    const heardAt = [
      ...rest.map((r) => ({ at: r[0], orbit: r, rate: undefined })),
      ...x100Blackout.warp.map(([at, rate]) => ({
        at,
        orbit: undefined,
        rate,
      })),
    ].sort((a, b) => a.at - b.at);
    mount();
    hear({ orbit: orbitOf(first) }, UT + first[0]);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + first[0]));

    /* From here each flight lands as many game seconds after it is sent as the warp rate makes of the real time it takes. */
    holding = [];
    const due: { at: number; land: () => void }[] = [];
    let rate = x100Blackout.warp[0][1];
    let lastRead = first;
    /** The instants no run reached, in seconds since the first reading. */
    const unreached: number[] = [];
    /** How far the run that stands has the orbit's size from the last reading's, at each instant no reading of the craft is newer than the gap between two. */
    let sizeOff = 0;
    for (const { at, orbit, rate: said } of heardAt) {
      for (const flight of due.filter((d) => d.at <= at)) {
        due.splice(due.indexOf(flight), 1);
        flight.land();
      }
      await landed();
      if (orbit) {
        lastRead = orbit;
        h.say("vessel.orbit", orbitOf(orbit), UT + at);
      } else {
        rate = said ?? rate;
        h.say("time.warp", { warpRate: rate, warpMode: 0 }, UT + at);
      }
      await landed();
      /* A screen reads the run at the game time it has reached, and tells the controller when that is past the run's end. */
      const standing = liveRunNow();
      if (standing && UT + at > standing.endUt) noteLiveRunAskedPast(UT + at);
      await landed();
      for (const land of holding.splice(0))
        due.push({ at: at + FLIGHT_SECONDS * rate, land });
      const now = liveRunNow()?.stateAt(UT + at);
      if (!now) unreached.push(at);
      else sizeOff = Math.max(sizeOff, Math.abs(now.sma - lastRead[2]));
    }
    landAll();
    expect(unreached).toEqual([]);
    /* The orbit read before each blackout is the one the run has the craft on through it: the readings themselves vary by under 20 m. */
    expect(sizeOff).toBeLessThan(50);
  }, 240_000);

  /** Hears the craft every ten seconds to 40 short of the middle of its first run, and returns that run and the time of the last reading. */
  const readToBlackout = async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const first = liveRunNow();
    if (!first) throw new Error("no run stands");
    const last = UT + Math.floor((first.endUt - UT) / 20) * 10 - 40;
    for (let at = UT + 10; at <= last; at += 10) {
      h.say("vessel.orbit", orbitAtTime(at), at);
      await landed();
    }
    expect(liveRunNow()).toBe(first);
    return { first, last };
  };

  it("flies one run from the last readings of a craft no longer read, and no more however long the ground hears nothing of it", async () => {
    const { first, last } = await readToBlackout();
    const flown = predictions;
    /* The ground hears the warp rate every 30 seconds to two turns past the end of the first run. */
    const span = first.endUt - first.startUt;
    for (let at = last + 30; at <= first.endUt + 2 * span; at += 30) {
      h.say("time.warp", { warpRate: 1, warpMode: 0 }, at);
      await landed();
      if (at <= last + span)
        expect(liveRunNow()?.stateAt(at), `${at - UT} s`).toBeDefined();
    }
    expect(predictions).toBe(flown + 1);
    expect(liveRunNow()?.startUt).toBe(last);
  }, 60_000);

  it("waits for the orbit's reading where the craft's other readings go on past it, as when the game comes back from elsewhere", async () => {
    const { first, last } = await readToBlackout();
    const flown = predictions;
    for (let at = last + 30; at <= first.endUt; at += 30) {
      h.say("vessel.control", control(), at);
      h.say("time.warp", { warpRate: 1, warpMode: 0 }, at);
      await landed();
    }
    expect(predictions).toBe(flown);
  }, 60_000);
});

/** The craft as the game reads it once `count` of its outermost parts have gone, in the parts list and the flight model alike. */
function without(count: number) {
  const wire: {
    "vessel.parts": { parts: { id: string; parentId?: string | null }[] };
    "vessel.flightModel": { parts: { id: string }[] };
  } = JSON.parse(JSON.stringify(craft()));
  for (let k = 0; k < count; k++) {
    const rows = wire["vessel.parts"].parts;
    const leaf = [...rows]
      .reverse()
      .find((p) => !rows.some((q) => q.parentId === p.id));
    if (!leaf) throw new Error("the craft has no part left to lose");
    wire["vessel.parts"].parts = rows.filter((p) => p.id !== leaf.id);
    wire["vessel.flightModel"].parts = wire["vessel.flightModel"].parts.filter(
      (p) => p.id !== leaf.id,
    );
  }
  return wire;
}

/** Says the craft with `count` parts gone, the flight model ahead of the parts list as the game sends them. */
function shed(count: number, at: number) {
  const less = without(count);
  h.say("vessel.orbit", craft()["vessel.orbit"], at);
  h.say("vessel.flightModel", less["vessel.flightModel"], at);
  h.say("vessel.parts", less["vessel.parts"], at);
  return less["vessel.parts"].parts.length;
}

/** Lets what was said reach the workers, which hold each prediction they are sent. */
const sent = () => new Promise((r) => setTimeout(r, 50));

/** Lands the predictions that wait, and those the flights they belong to send after, until none is left in the air. */
async function landEach() {
  while (air.flights > 0 || (holding?.length ?? 0) > 0) {
    for (const land of holding?.splice(0) ?? []) land();
    await new Promise((r) => setTimeout(r, 5));
  }
  await landed();
}

describe("a craft that sheds parts", () => {
  it("keeps the run that stands until the run flown for the parts it has left is in", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const before = liveRunNow();
    const from = given.length;
    holding = [];
    shed(1, UT + 1);
    await sent();
    expect(liveRunNow()).toBe(before);
    await landEach();
    expect(liveRunNow()?.startUt).toBe(UT + 1);
    expect(given.slice(from)).not.toContain(undefined);
  }, 60_000);

  it("lands a run as soon as one can while three parts go one after another, each before the last one's flight is down", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const from = given.length;
    holding = [];
    shed(1, UT + 1);
    await sent();
    shed(2, UT + 2);
    await sent();
    const left = shed(3, UT + 3);
    await sent();
    /* The flight for the second part gone took over from the first's, and the third waits for it. */
    for (const land of holding.splice(0)) land();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 2));
    await landEach();
    expect(liveRunNow()?.startUt).toBe(UT + 3);
    expect(lastInput?.craft.parts).toHaveLength(left);
    expect(given.slice(from)).not.toContain(undefined);
  }, 60_000);

  it("takes the run away at once for another craft", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    holding = [];
    h.say(
      "vessel.identity",
      Object.assign({}, craft()["vessel.identity"], {
        vesselId: "another-craft",
      }),
      UT + 1,
    );
    await sent();
    expect(liveRunNow()).toBeUndefined();
    landAll();
    await landed();
  }, 60_000);
});

describe("a craft coasting with SAS on a direction the run does not model", () => {
  it.each([
    ["normal", SasMode.Normal],
    ["manoeuvre", SasMode.Maneuver],
    ["target", SasMode.Target],
    ["radial out", SasMode.RadialOut],
  ] as const)(
    "keeps its run while SAS holds %s, and the run names what it left out",
    async (name, sasMode) => {
      mount();
      hear({ control: control({ sasMode, throttle: 0 }) });
      await until(() => expect(liveRunNow()?.startUt).toBe(UT));
      const run = liveRunNow();
      expect(run?.notKnown).toBeUndefined();
      expect(run?.stateAt(UT + 10)).toBeDefined();
      expect(run?.gaps).toContain(`SAS ${name} mode is not modelled`);
    },
    60_000,
  );

  it("keeps a run when SAS is turned from stability assist to the manoeuvre", async () => {
    mount();
    hear({
      control: control({ sasMode: SasMode.StabilityAssist, throttle: 0 }),
    });
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    h.say("vessel.orbit", craft()["vessel.orbit"], UT + 1);
    h.say(
      "vessel.control",
      control({ sasMode: SasMode.Maneuver, throttle: 0 }),
      UT + 1,
    );
    await landed();
    expect(liveRunNow()?.notKnown).toBeUndefined();
    expect(liveRunNow()?.stateAt(UT + 10)).toBeDefined();
  }, 60_000);

  it("gives no run under thrust, and says why", async () => {
    mount();
    hear({ control: control({ sasMode: SasMode.Normal, throttle: 1 }) });
    await until(() =>
      expect(liveRunNow()?.notKnown).toBe("SAS normal mode is not modelled"),
    );
  }, 60_000);
});

describe("a craft that gains a part", () => {
  it("flies once the flight model catches up with a part the parts list gained", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const wire: {
      "vessel.parts": { parts: { id: string; parentId?: string | null }[] };
      "vessel.flightModel": { parts: { id: string; power?: unknown[] }[] };
    } = JSON.parse(JSON.stringify(craft()));
    const rows = wire["vessel.parts"].parts;
    const leaf = [...rows]
      .reverse()
      .find((p) => !rows.some((q) => q.parentId === p.id));
    if (!leaf) throw new Error("the craft has no outermost part");
    const figures = wire["vessel.flightModel"].parts.find(
      (p) => p.id === leaf.id,
    );
    const grown = {
      ...wire["vessel.parts"],
      parts: [...rows, { ...leaf, id: "gained-1" }],
    };
    /* The part gained draws and charges nothing, so its figures change nothing a run is flown against. */
    const model = {
      ...wire["vessel.flightModel"],
      parts: [
        ...wire["vessel.flightModel"].parts,
        { ...figures, id: "gained-1", power: [] },
      ],
    };
    h.say("vessel.orbit", craft()["vessel.orbit"], UT + 1);
    h.say("vessel.parts", grown, UT + 1);
    await landed();
    const flown = predictions;
    h.say("vessel.flightModel", model, UT + 1.25);
    await landed();
    expect(predictions).toBeGreaterThan(flown);
    expect(liveRunNow()?.startUt).toBe(UT + 1);
    expect(lastInput?.craft.parts).toHaveLength(grown.parts.length);
  }, 60_000);
});

describe("an orbit reading that arrives out of order", () => {
  it("keeps the run that stands when one orbit reading arrives behind a newer one", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    h.say("vessel.orbit", craft()["vessel.orbit"], UT + 2);
    await landed();
    const stands = liveRunNow();
    const flown = predictions;
    h.say("vessel.orbit", craft()["vessel.orbit"], UT - 5);
    expect(liveRunNow()).toBe(stands);
    h.say("vessel.orbit", craft()["vessel.orbit"], UT + 3);
    await landed();
    expect(liveRunNow()).toBe(stands);
    expect(predictions).toBe(flown);
  }, 60_000);

  it("takes the game as gone back when the next orbit reading is behind too", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    h.say("vessel.orbit", craft()["vessel.orbit"], UT - 600);
    h.say("vessel.orbit", craft()["vessel.orbit"], UT - 599);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT - 599));
  }, 60_000);

  it("takes the game as gone back at the first orbit reading when the craft's other readings went back with it", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    hear({}, UT - 600);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT - 600));
  }, 60_000);
});

describe("a switch to another craft", () => {
  const other = () =>
    Object.assign({}, craft()["vessel.identity"], {
      vesselId: "another-craft",
    });

  it("flies nothing from the readings of the craft left behind, and flies once the new craft's own are in", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    const flown = predictions;
    h.say("vessel.identity", other(), UT + 1);
    h.say("vessel.orbit", { ...craft()["vessel.orbit"], sma: 900_000 }, UT + 1);
    await landed();
    expect(liveRunNow()).toBeUndefined();
    expect(predictions).toBe(flown);
    const less = without(1);
    h.say("vessel.flightModel", less["vessel.flightModel"], UT + 1);
    h.say("vessel.parts", less["vessel.parts"], UT + 1);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 1));
    expect(lastInput?.craft.parts).toHaveLength(
      less["vessel.parts"].parts.length,
    );
  }, 60_000);

  it("does not wait for ever for a reading of the new craft that never comes", async () => {
    mount();
    hear();
    await until(() => expect(liveRunNow()?.startUt).toBe(UT));
    h.say("vessel.identity", other(), UT + 1);
    for (let k = 1; k <= 8; k++)
      h.say("vessel.orbit", craft()["vessel.orbit"], UT + 1 + k / 4);
    await until(() => expect(liveRunNow()?.startUt).toBe(UT + 3));
  }, 60_000);
});
