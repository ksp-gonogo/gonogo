import { predict } from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import { SasMode, value } from "@ksp-gonogo/sitrep-sdk";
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
  h.say("trackingStation.bodies", bodies(), at);
  h.say("vessel.parts", wire["vessel.parts"], at);
  h.say("vessel.flightModel", wire["vessel.flightModel"], at);
  h.say("vessel.structure", wire["vessel.structure"], at);
  h.say("vessel.identity", wire["vessel.identity"], at);
  h.say("vessel.control", over.control ?? control(), at);
  h.say("vessel.attitude", { heading: 90, pitch: 0, roll: 0 }, at);
  h.say("system.uplink.pending", { pending: over.pending ?? [] }, at);
  h.say("dv.stages", [{ stage: 0, burnTime: 60 }], at);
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
    expect(run?.gaps.join(" ")).toContain("pointing along its path");
    expect(run?.endReason).toBe("one orbit ahead");
  });

  it("states no terrain gap for a run that does not come down", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    expect(liveRunNow()?.gaps.join(" ")).not.toContain("terrain");
  });

  it("states the ground as taken below the craft now when the run comes down and nothing gives the ground", async () => {
    mount();
    hear({ orbit: FALLING() });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    expect(liveRunNow()?.endReason).toBe("the craft reaches the ground");
    expect(liveRunNow()?.gaps.join(" ")).toContain(
      "terrain ahead of the craft is not known",
    );
  });

  it("says the ground is taken as sea level when the reading does not give its height", async () => {
    mount();
    hear({ orbit: FALLING(), terrain: false });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    expect(liveRunNow()?.gaps.join(" ")).toContain("taken as sea level");
  });

  it("flies the run again down to the game's height of the ground where it comes down, and drops the gap", async () => {
    const asked: unknown[] = [];
    mount(() => ({
      label: "terrain",
      heights: async (body, points) => {
        asked.push([body, points]);
        return [1_500];
      },
    }));
    hear({ orbit: FALLING() });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    const sea = liveRunNow();
    await vi.waitFor(() => expect(predictions).toBe(2));
    await vi.waitFor(() =>
      expect(liveRunNow()?.gaps.join(" ")).not.toContain("terrain"),
    );
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject(["Kerbin", [{}]]);
    /* Higher ground is met sooner. */
    expect(liveRunNow()?.endUt).toBeLessThan(sea?.endUt ?? 0);
  });

  it("keeps the gap where the mod gives no height", async () => {
    mount(() => ({ label: "terrain", heights: async () => undefined }));
    hear({ orbit: FALLING() });
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    await new Promise((r) => setTimeout(r, 50));
    expect(predictions).toBe(1);
    expect(liveRunNow()?.gaps.join(" ")).toContain("terrain ahead");
  });

  it("does not ask for terrain for a run that does not come down", async () => {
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
    expect(asks).toBe(0);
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
    mount();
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

  it("gives the store nothing when it is stopped", async () => {
    mount();
    hear();
    await vi.waitFor(() => expect(liveRunNow()?.startUt).toBe(UT));
    stop();
    expect(liveRunNow()).toBeUndefined();
  });
});

void value;
