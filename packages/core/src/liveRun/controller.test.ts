import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { SasMode, SpeedDisplayMode, value } from "@ksp-gonogo/sitrep-sdk";
import { liveRunNow, setLiveRun } from "@ksp-gonogo/sitrep-sdk/spine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editorWire } from "../planning/editorFixture";
import { flightWire } from "../planning/flightFixture";
import { type LiveRunContext, startLiveRun } from "./controller";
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

function mount(terrain?: LiveRunContext["terrain"]) {
  predictions = 0;
  given = [];
  stop = startLiveRun({
    onRun: (run) => given.push(run),
    watch: h.watch,
    paths: () => keplerSource,
    terrain,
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
}

const craft = () =>
  flightWire(editorWire("editor-two-stage"), bodies() as never, UT, {
    node: false,
  });

function hear(over: Record<string, unknown> = {}, at = UT) {
  const wire = craft();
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
    await vi.waitFor(() =>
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

  it("gives the store nothing when it is stopped", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    stop();
    expect(liveRunNow()).toBeUndefined();
  });
});

void value;
