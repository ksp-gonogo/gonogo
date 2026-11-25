import { type PredictionInput, predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  type CommsEnd,
  clearCommsModels,
  registerCommsModel,
  SasMode,
  SpeedDisplayMode,
  value,
} from "@ksp-gonogo/sitrep-sdk";
import {
  labDataStore,
  labScienceStore,
  liveRunNow,
  setLiveRun,
} from "@ksp-gonogo/sitrep-sdk/spine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editorWire } from "../planning/editorFixture";
import { flightWire } from "../planning/flightFixture";
import { type LiveRunContext, startLiveRun } from "./controller";
import { registerLabModel } from "./labModel";
import { runFromRelay } from "./relay";
import type { LiveRunFlown } from "./runOf";

const UT = 50_000;

/** The craft's height and speed in its circular orbit, as vessel.flight carries them. */
const FLIGHT = {
  latitude: 0,
  longitude: 0,
  altitudeAsl: 100_000,
  orbitalSpeed: 2_246,
};
const KERBIN_RADIUS = 600_000;

const bodies = () => ({
  bodies: [
    {
      name: "Sun",
      index: 0,
      parentIndex: null,
      radius: 261_600_000,
      gravParameter: 1.1723327948324905e18,
      rotationPeriod: 432_000,
      initialRotation: 0,
    },
    {
      name: "Kerbin",
      index: 1,
      parentIndex: 0,
      radius: 600_000,
      gravParameter: 3_531_599_999_999.9995,
      sphereOfInfluence: 84_159_286.47963049,
      rotationPeriod: 21_549.425183089825,
      highestTerrain: 6_761,
      initialRotation: 90,
      orbit: {
        sma: 13_599_840_256,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 3.14000010490417,
        epoch: 0,
      },
    },
    {
      name: "Mun",
      index: 2,
      parentIndex: 1,
      radius: 200_000,
      gravParameter: 65_138_397_520.78069,
      sphereOfInfluence: 2_429_559.1165647474,
      rotationPeriod: 138_984.37657447575,
      initialRotation: 230,
      orbit: {
        sma: 12_000_000,
        ecc: 0,
        inc: 0,
        lan: 0,
        argPe: 0,
        meanAnomalyAtEpoch: 1.70000004768372,
        epoch: 0,
      },
    },
  ],
});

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

/** What the controller last asked the worker to fly. */
let lastInput: PredictionInput | undefined;

function mount(
  terrain?: LiveRunContext["terrain"],
  loadModule?: LiveRunContext["loadModule"],
) {
  predictions = 0;
  given = [];
  stop = startLiveRun({
    onRun: (run) => given.push(run),
    watch: h.watch,
    paths: () => keplerSource,
    terrain,
    ...(loadModule ? { loadModule } : {}),
    client: {
      predict: async (request) => {
        predictions += 1;
        lastInput = request.input;
        return predict(request.input, {
          paths: request.paths,
          batches: request.batches,
          maxTime: request.maxTime,
        });
      },
    },
  });
}

const craft = () =>
  flightWire(editorWire("editor-two-stage"), bodies() as never, UT, {
    node: false,
  });

function hear(over: Record<string, unknown> = {}, at = UT) {
  const wire = craft();
  if (!over.bodiesLast)
    h.say("trackingStation.bodies", over.bodies ?? bodies(), at);
  h.say("vessel.parts", wire["vessel.parts"], at);
  h.say("vessel.flightModel", wire["vessel.flightModel"], at);
  h.say("vessel.structure", wire["vessel.structure"], at);
  h.say("vessel.identity", wire["vessel.identity"], at);
  h.say("vessel.control", over.control ?? control(), at);
  h.say("vessel.attitude", { heading: 90, pitch: 0, roll: 0 }, at);
  h.say("system.uplink.pending", { pending: over.pending ?? [] }, at);
  h.say("dv.stages", [{ stage: 0, burnTime: 60 }], at);
  h.say("vessel.target", over.target ?? null, at);
  h.say(
    "vessel.flight",
    over.terrain === false
      ? FLIGHT
      : { ...FLIGHT, altitudeTerrain: FLIGHT.altitudeAsl },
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

  it("flies again for a reading that misses by more than the run has missed before, once a newer orbit reading is in", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const wire = craft();
    /* The first miss at a lead is the first thing measured, so it cannot be outside anything. */
    h.say(
      "vessel.flight",
      { ...FLIGHT, altitudeAsl: FLIGHT.altitudeAsl + 2 },
      UT + 20,
    );
    const flown = predictions;
    /* A later reading that misses by more is outside what was measured before. */
    h.say(
      "vessel.flight",
      { ...FLIGHT, altitudeAsl: FLIGHT.altitudeAsl + 900 },
      UT + 40,
    );
    await new Promise((r) => setTimeout(r, 30));
    expect(predictions).toBe(flown);
    const orbit = wire["vessel.orbit"];
    h.say("vessel.orbit", { ...orbit, epoch: UT + 60 }, UT + 60);
    await vi.waitFor(() => expect(predictions).toBeGreaterThan(flown));
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT + 60));
  });

  it("hands the run the craft's roll with a bank to the right positive, which is the wire's roll turned about", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    h.say("vessel.attitude", { heading: 90, pitch: 0, roll: 30 });
    h.say("vessel.control", control({ throttle: 0.5 }));
    await vi.waitFor(() => expect(lastInput?.start?.attitude?.roll).toBe(-30));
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
    expect(JSON.stringify(sent).length).toBeLessThan(150_000);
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

    it("is not known, with the reason, when the speed signals travel at is not read", async () => {
      mount();
      hearComms();
      hear();
      await vi.waitFor(() => expect(liveRunNow()?.delayAt).toBeDefined());
      expect(liveRunNow()?.delayAt?.(UT + 600)).toEqual({
        notKnown: "how fast signals travel is not read",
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

  it("gives the store nothing when it is stopped", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    stop();
    expect(liveRunNow()).toBeUndefined();
  });
});

void value;
