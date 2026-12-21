import { readingSource, value } from "@ksp-gonogo/sitrep-sdk";
import { overlayCovers } from "@ksp-gonogo/sitrep-sdk/spine";
import { describe, expect, it, vi } from "vitest";
import { stripEpochs } from "./full-history-replay";
import { solveSelfOrbit } from "./index";
import {
  applyLayerDelta,
  buildModeLayer,
  buildModeLayerSliced,
  getModeLayer,
  getRelayedModeLayer,
  layerDelta,
  type ModeLayer,
  missingTopicField,
  modeFrames,
  modeRuns,
  recordedModeFrames,
  setModeLayer,
  setRelayedModeLayer,
  stampedModeFrames,
  withModeRuns,
} from "./mode-layer";

const orbit = (sma: number) => ({
  referenceBodyIndex: 1,
  sma,
  ecc: 0.1,
  inc: 0,
  lan: 0,
  argPe: 0,
  meanAnomalyAtEpoch: 0,
  epoch: 1000,
  mu: 3.5316e12,
  timeToAp: null,
  timeToPe: null,
  encounter: null,
  patches: [],
  horizon: { kind: 1, trajectoryKind: 1, untilUt: null, departure: null },
  meta: { source: "vessel:a", quality: 0 },
});

describe("a mode's samples as frames", () => {
  it("carry the mode's id", () => {
    const built = modeFrames("replay", [
      { topic: "vessel.orbit", validAt: 1000, payload: orbit(700_000) },
    ]);
    if (!("frames" in built)) throw new Error(built.refused);
    expect(JSON.parse(built.frames[0] ?? "").meta.mode).toBe("replay");
  });

  it("are refused, naming the field, when a sample lacks one its contract gives it", () => {
    const { horizon: _horizon, ...partial } = orbit(700_000);
    expect(missingTopicField("vessel.orbit", partial)).toBe("horizon");
    expect(
      modeFrames("replay", [
        { topic: "vessel.orbit", validAt: 1000, payload: partial },
      ]),
    ).toEqual({
      refused:
        "a vessel.orbit sample has no horizon, which its contract gives it",
    });
  });

  it("are refused for one of the dashboard's own Topics, which no mode answers", () => {
    expect(
      modeFrames("replay", [
        { topic: "mode.state", validAt: 1000, payload: {} },
      ]),
    ).toEqual({
      refused: "mode.state is the dashboard's own, which no mode answers",
    });
  });
});

describe("a mode's store", () => {
  const built = modeFrames("replay", [
    { topic: "vessel.orbit", validAt: 2000, payload: orbit(900_000) },
    { topic: "vessel.orbit", validAt: 1000, payload: orbit(700_000) },
  ]);
  if (!("frames" in built)) throw new Error(built.refused);
  const overlay = buildModeLayer({
    mode: "replay",
    entry: 1,
    modelled: false,
    frames: built.frames,
  });
  if (!overlay) throw new Error("a layer with samples built no store");
  const readAt = (ut: number) => {
    overlay.store.clock.scrubTo(ut);
    overlay.store.beginFrame();
    return overlay.store.sampleReading<{ sma: unknown }>("vessel.orbit");
  };

  it("answers with the newest sample at or before the moment on screen", () => {
    const early = readAt(1500);
    const late = readAt(2500);
    if (early.state !== "observed" || late.state !== "observed") {
      throw new Error(`states were ${early.state} and ${late.state}`);
    }
    expect(Number(early.value.sma)).toBe(700_000);
    expect(Number(late.value.sma)).toBe(900_000);
  });

  it("says which mode supplied the reading and that it is modelled", () => {
    const reading = readAt(1500);
    expect(readingSource(reading)).toEqual({
      mode: "replay",
      modelled: false,
    });
  });

  it("carries where the star is overhead along the timeline, when the layer states it", () => {
    const sun = [
      { ut: 1000, latitude: 0, longitude: 10 },
      { ut: 2000, latitude: 0, longitude: -50 },
    ];
    const withSun = buildModeLayer({
      mode: "replay",
      entry: 1,
      modelled: false,
      frames: built.frames,
      subsolar: sun,
    });
    expect(withSun?.subsolar).toEqual(sun);
    expect(overlay.subsolar).toBeUndefined();
  });

  it("is not built for a layer with no sample, so the Topic stays the live game's", () => {
    expect(
      buildModeLayer({ mode: "replay", entry: 1, modelled: false, frames: [] }),
    ).toBeUndefined();
  });

  it("answers for the whole craft, and for none of the dashboard's own Topics", () => {
    expect(overlayCovers(overlay, "vessel.orbit")).toBe(true);
    // A Topic about the game the layer has no sample for is the mode's to answer as not known.
    expect(overlayCovers(overlay, "vessel.flight.altitudeAsl")).toBe(true);
    expect(overlayCovers(overlay, "mode.state")).toBe(false);
    expect(overlayCovers(overlay, "system.uplinks")).toBe(false);
  });
});

describe("the runs a layer holds beside the main one", () => {
  const frames = modeFrames("planning", [
    { topic: "vessel.orbit", validAt: 1000, payload: orbit(700_000) },
  ]);
  if (!("frames" in frames)) throw new Error(frames.refused);
  const source = Array.from({ length: 16 }, (_, i) => ({
    weight: 1 / 16,
    samples: [
      { topic: "vessel.orbit", validAt: 20 + i, payload: orbit(800_000 + i) },
      { topic: "vessel.orbit", validAt: 10 + i, payload: orbit(700_000 + i) },
    ],
  }));
  const layer = (runs: number): ModeLayer => ({
    mode: "planning",
    entry: 1,
    modelled: true,
    frames: frames.frames,
    runs: modeRuns(source.slice(0, runs)),
  });

  it("are grouped and put in time order once, however many batches carry them again", () => {
    const overlay = buildModeLayer(layer(8));
    if (!overlay?.runs) throw new Error("a layer with runs built none");
    const first = overlay.runs("vessel.orbit");
    expect(first).toHaveLength(8);
    expect(first[0].samples.map((s) => s.validAt)).toEqual([10, 20]);
    const next = withModeRuns(overlay, layer(16).runs);
    const second = next.runs?.("vessel.orbit") ?? [];
    expect(second).toHaveLength(16);
    for (const [i, run] of first.entries())
      expect(second[i].samples).toBe(run.samples);
  });
});

describe("a layer as it is sent to a station that holds the one before", () => {
  const track = (n: number) => [
    { topic: "vessel.flight", validAt: n, payload: { latitude: n } },
  ];
  /* A source publishes the runs it has so far each time, the earlier ones as the arrays it published before. */
  const source = Array.from({ length: 24 }, (_, i) => ({
    weight: 1 / 24,
    samples: track(i),
  }));
  const frames = ["a", "b"];
  const layer = (runs: number, revision = 1, of = frames): ModeLayer => ({
    mode: "planning",
    entry: 1,
    modelled: true,
    frames: of,
    revision,
    ...(runs > 0 ? { runs: modeRuns(source.slice(0, runs)) } : {}),
  });
  /** A layer as it reaches the other end of a data channel. */
  const overTheWire = <T>(value: T): T => JSON.parse(JSON.stringify(value));

  it("keeps a run it already sent when its steps and devices come again as new arrays with the same content", () => {
    const steps = () => [{ id: "up", kind: "launch", fromUt: 0, toUt: 90 }];
    const devices = () =>
      [{ id: "engine", fromUt: 0, toUt: 90, on: true }] as never;
    const runs = (n: number) =>
      modeRuns(
        source
          .slice(0, n)
          .map((r) => ({ ...r, steps: steps(), devices: devices() })),
      );
    const withRuns = (n: number): ModeLayer => ({
      ...layer(0),
      runs: runs(n),
    });
    const delta = layerDelta(withRuns(8), withRuns(16));
    expect(delta.reuse).toEqual({ frames: true, runs: 8 });
    expect(delta.layer.runs).toHaveLength(8);
    const { layer: part, reuse } = overTheWire(delta);
    expect(applyLayerDelta(overTheWire(withRuns(8)), part, reuse!)).toEqual(
      overTheWire(withRuns(16)),
    );
    const all = withRuns(16);
    const changed: ModeLayer = {
      ...all,
      runs: all.runs?.map((run, i) =>
        i === 0
          ? {
              ...run,
              steps: [{ id: "up", kind: "launch", fromUt: 0, toUt: 91 }],
            }
          : run,
      ),
    };
    expect(layerDelta(withRuns(8), changed).reuse).toEqual({
      frames: true,
      runs: 0,
    });
  });

  it("sends the first layer whole, and each batch after it as its runs alone", () => {
    expect(layerDelta(null, layer(0))).toEqual({ layer: layer(0) });
    const first = layerDelta(layer(0), layer(8));
    expect(first.reuse).toEqual({ frames: true, runs: 0 });
    expect(first.layer.frames).toEqual([]);
    expect(first.layer.runs).toHaveLength(8);
    const second = layerDelta(layer(8), layer(16));
    expect(second.reuse).toEqual({ frames: true, runs: 8 });
    expect(second.layer.runs).toHaveLength(8);
    expect(second.layer.runs?.[0].samples[0].validAt).toBe(8);
  });

  it("sends new frames with only the runs the station lacks when the run every tile reads changes", () => {
    const other = ["c"];
    const delta = layerDelta(layer(16), layer(16, 2, other));
    expect(delta.reuse).toEqual({ frames: false, runs: 16 });
    expect(delta.layer.frames).toBe(other);
    expect(delta.layer.runs).toEqual([]);
  });

  it("sends a layer whole for another mode, another entry, or one that lost runs", () => {
    expect(
      layerDelta({ ...layer(8), entry: 2 }, layer(8)).reuse,
    ).toBeUndefined();
    expect(
      layerDelta({ ...layer(8), mode: "replay" }, layer(8)).reuse,
    ).toBeUndefined();
    expect(layerDelta(layer(16, 1), layer(8, 2, ["c"])).reuse).toBeUndefined();
  });

  it("is put back whole by the station, with the frames it already holds", () => {
    let held: ModeLayer | undefined;
    let sent: ModeLayer | null = null;
    for (const next of [
      layer(0),
      layer(8),
      layer(16),
      layer(16, 2, ["c"]),
      layer(24, 2, ["c"]),
    ]) {
      const { layer: part, reuse } = overTheWire(layerDelta(sent, next));
      const before: ModeLayer | undefined = held;
      held = reuse ? applyLayerDelta(before, part, reuse) : part;
      sent = next;
      expect(held).toEqual(overTheWire(next));
      /* Frames left out are the ones the station held, the same array, so it keeps the store it built from them. */
      if (reuse?.frames) expect(held?.frames).toBe(before?.frames);
    }
  });

  it("is refused by a station that does not hold what was left out", () => {
    const { layer: part, reuse } = layerDelta(layer(8), layer(16));
    if (!reuse) throw new Error("nothing was left out");
    expect(applyLayerDelta(undefined, part, reuse)).toBeUndefined();
    expect(applyLayerDelta(layer(0), part, reuse)).toBeUndefined();
    expect(
      applyLayerDelta({ ...layer(8), revision: 7 }, part, reuse),
    ).toBeUndefined();
    expect(
      applyLayerDelta({ ...layer(8), entry: 2 }, part, reuse),
    ).toBeUndefined();
  });
});

describe("a layer of a result still being worked out", () => {
  it("carries the runs still being worked out, which the station is sent whole with each layer", () => {
    const recorded = modeFrames("replay", [
      { topic: "vessel.orbit", validAt: 1000, payload: orbit(700_000) },
    ]);
    if ("refused" in recorded) throw new Error(recorded.refused);
    const forming = {
      superseded: false,
      paths: [{ main: true, places: [{ latitude: 1, longitude: 2 }] }],
    };
    const of = (places: number): ModeLayer => ({
      mode: "replay",
      entry: 1,
      modelled: false,
      frames: recorded.frames,
      revision: 1,
      forming: {
        ...forming,
        paths: [
          {
            main: true,
            places: Array.from({ length: places }, () => ({
              latitude: 1,
              longitude: 2,
            })),
          },
        ],
      },
    });
    expect(buildModeLayer(of(1))?.forming).toEqual(forming);
    const { layer: part, reuse } = layerDelta(of(1), of(2));
    expect(part.frames).toEqual([]);
    expect(reuse && applyLayerDelta(of(1), part, reuse)).toEqual(of(2));
    expect(
      buildModeLayer({ ...of(1), forming: undefined })?.forming,
    ).toBeUndefined();
  });
});

describe("a run's own steps in a layer", () => {
  it("are carried with the run, and a run that states none carries none", () => {
    const steps = [{ id: "a", kind: "wait", fromUt: 0, toUt: 10 }];
    const samples = [{ topic: "vessel.orbit", validAt: 1, payload: {} }];
    const [withSteps, without] = modeRuns([
      { weight: 1, steps, samples },
      { weight: 1, samples: [...samples] },
    ]);
    expect(withSteps?.steps).toBe(steps);
    expect(without && "steps" in without).toBe(false);
  });
});

describe("a station's own mode layer beside the one the host sent", () => {
  const ownLayer: ModeLayer = {
    mode: "planning",
    entry: -1,
    modelled: true,
    frames: [],
  };
  const hostLayer: ModeLayer = {
    mode: "planning",
    entry: 4,
    modelled: true,
    frames: [],
  };

  it("keeps the station's own layer when the host leaves its mode", () => {
    setRelayedModeLayer(hostLayer);
    setModeLayer(ownLayer);
    setRelayedModeLayer(undefined);
    expect(getModeLayer()).toBe(ownLayer);
    setModeLayer(undefined);
  });

  it("shows the host's layer again, and keeps it to build on, once the station's own mode ends", () => {
    setRelayedModeLayer(hostLayer);
    setModeLayer(ownLayer);
    setModeLayer(undefined);
    expect(getModeLayer()).toBe(hostLayer);
    expect(getRelayedModeLayer()).toBe(hostLayer);
    setRelayedModeLayer(undefined);
  });
});

describe("frames a source built already stamped", () => {
  const frame = (topic: string, meta: Record<string, unknown>) =>
    JSON.stringify({ type: "stream-data", topic, payload: {}, meta });

  it("are passed on as the same list, unread, for the mode they were stamped for", () => {
    const built = [frame("vessel.flight", { validAt: 1, mode: "planning" })];
    const marked = stampedModeFrames("planning", built);
    expect(recordedModeFrames("planning", marked)).toBe(built);
  });

  it("are stamped as any recorded frames are for another mode", () => {
    const built = stampedModeFrames("planning", [
      frame("vessel.flight", { validAt: 1, mode: "planning" }),
      frame("mode.current", { validAt: 1 }),
    ]);
    expect(recordedModeFrames("replay", built)).toEqual([
      frame("vessel.flight", { validAt: 1, mode: "replay" }),
    ]);
  });

  it("read the same as when the host stamps them itself", () => {
    const raw = [frame("vessel.flight", { validAt: 1, timelineEpoch: 0 })];
    const once = recordedModeFrames("planning", raw);
    expect(recordedModeFrames("planning", [...once])).toEqual(once);
  });
});

describe("a mode's frames on their way to the replay", () => {
  const built = modeFrames("replay", [
    { topic: "vessel.orbit", validAt: 1000, payload: orbit(700_000) },
    { topic: "vessel.orbit", validAt: 2000, payload: orbit(900_000) },
  ]);
  if (!("frames" in built)) throw new Error(built.refused);

  it("read the same unstripped as stripped where every frame's epoch is 0", () => {
    expect(
      stripEpochs({ subscribedTopics: [], frames: built.frames }).frames,
    ).toEqual(built.frames);
  });

  it("are stripped where one frame's epoch is not 0, so the replay keeps the frames before it", () => {
    const [early, late] = built.frames;
    const later: { meta: Record<string, unknown> } = JSON.parse(late);
    later.meta.timelineEpoch = 3;
    const overlay = buildModeLayer({
      mode: "replay",
      entry: 1,
      modelled: false,
      frames: [early, JSON.stringify(later)],
    });
    expect(
      overlay?.store.sampleRange("vessel.orbit", 0, Number.POSITIVE_INFINITY),
    ).toHaveLength(2);
  });
});

describe("a layer's summary", () => {
  const built = modeFrames("replay", [
    { topic: "vessel.orbit", validAt: 2000, payload: orbit(900_000) },
    { topic: "vessel.orbit", validAt: 1000, payload: orbit(700_000) },
  ]);
  if (!("frames" in built)) throw new Error(built.refused);

  it("is what reading every frame of a mode's samples gives", () => {
    expect(built.summary).toEqual({
      topics: ["vessel.orbit"],
      firstValidAt: 1000,
    });
  });

  it("is left out of a layer sent without its frames, and put back from the one the station holds", () => {
    const layer: ModeLayer = {
      mode: "replay",
      entry: 1,
      modelled: false,
      revision: 1,
      frames: built.frames,
      ...(built.summary ? { summary: built.summary } : {}),
    };
    const delta = layerDelta(layer, { ...layer, runs: [] });
    expect(delta.reuse?.frames).toBe(true);
    expect(delta.layer.summary).toBeUndefined();
    expect(
      delta.reuse && applyLayerDelta(layer, delta.layer, delta.reuse)?.summary,
    ).toEqual(built.summary);
  });

  it("is not used in a shape this screen does not read, and the frames are read instead", () => {
    const overlay = buildModeLayer({
      mode: "replay",
      entry: 1,
      modelled: false,
      frames: built.frames,
      summary: { topics: "vessel.orbit", firstValidAt: 1000 } as never,
    });
    expect(
      overlay?.store.sampleRange("vessel.orbit", 0, Number.POSITIVE_INFINITY),
    ).toHaveLength(2);
  });
});

describe("a layer of many frames", () => {
  const samples = Array.from({ length: 19_000 }, (_, i) => ({
    topic: "vessel.orbit",
    validAt: 1000 + i,
    payload: orbit(700_000 + i),
  }));
  const built = modeFrames("planning", samples);
  if (!("frames" in built)) throw new Error(built.refused);
  const layer: ModeLayer = {
    mode: "planning",
    entry: 1,
    modelled: true,
    frames: built.frames,
    summary: built.summary,
  };

  it("is built in slices, so the screen is handed back to between them", async () => {
    let handedBack = 0;
    const overlay = await buildModeLayerSliced(layer, undefined, () => {
      handedBack += 1;
      return true;
    });
    expect(handedBack).toBeGreaterThan(3);
    const whole = buildModeLayer(layer);
    const read = (o: typeof overlay) =>
      o?.store.sampleRange("vessel.orbit", 0, Number.POSITIVE_INFINITY);
    expect(read(overlay)?.length).toBe(19_000);
    expect(read(overlay)?.map((p) => p.validAt)).toEqual(
      read(whole)?.map((p) => p.validAt),
    );
  });

  it("is dropped when it is no longer wanted before it is done", async () => {
    let asks = 0;
    const overlay = await buildModeLayerSliced(
      layer,
      undefined,
      () => ++asks < 2,
    );
    expect(overlay).toBeUndefined();
  });
});

describe("the live world a layer borrows", () => {
  it("leaves a held frame of bytes with the live game", async () => {
    const built = modeFrames("replay", [
      { topic: "vessel.orbit", validAt: 1000, payload: orbit(700_000) },
    ]);
    if (!("frames" in built)) throw new Error(built.refused);
    const world = {
      isWorld: (topic: string) => topic.startsWith("world."),
      held: [
        {
          topic: "world.map",
          payload: [new Uint8Array(2_000_000).fill(3)],
          meta: { source: "game" },
        },
        { topic: "world.tick", payload: { tick: 1 }, meta: { source: "game" } },
      ],
    };
    const layer = {
      mode: "replay",
      entry: 1,
      modelled: false,
      frames: built.frames,
    };
    let quickest = Number.POSITIVE_INFINITY;
    for (let i = 0; i < 3; i++) {
      const before = performance.now();
      const overlay = await buildModeLayerSliced(layer, world, () => true);
      quickest = Math.min(quickest, performance.now() - before);
      const held = (topic: string) =>
        overlay?.store.sampleRange(topic, 0, Number.POSITIVE_INFINITY) ?? [];
      expect(held("world.tick").map((p) => p.payload)).toEqual([{ tick: 1 }]);
      expect(held("world.map").length).toBe(0);
    }
    expect(quickest).toBeLessThan(30);
    const whole = buildModeLayer(layer, world);
    expect(
      whole?.store.sampleRange("world.map", 0, Number.POSITIVE_INFINITY)
        ?.length ?? 0,
    ).toBe(0);
  });

  it("sends a read of a world Topic to the live game, whether or not the layer borrowed its frame", () => {
    const built = modeFrames("replay", [
      { topic: "vessel.orbit", validAt: 1000, payload: orbit(700_000) },
    ]);
    if (!("frames" in built)) throw new Error(built.refused);
    const overlay = buildModeLayer(
      { mode: "replay", entry: 1, modelled: false, frames: built.frames },
      {
        isWorld: (topic: string) => topic.startsWith("world."),
        held: [
          {
            topic: "world.map",
            payload: [new Uint8Array(8).fill(3)],
            meta: { source: "game" },
          },
          {
            topic: "world.tick",
            payload: { tick: 1 },
            meta: { source: "game" },
          },
        ],
      },
    );
    expect(overlayCovers(overlay, "world.map")).toBe(false);
    expect(overlayCovers(overlay, "world.tick")).toBe(false);
    expect(overlayCovers(overlay, "vessel.orbit")).toBe(true);
  });

  it("writes a held frame's payload once, however many times the layer is built", () => {
    let written = 0;
    const payload = {
      toJSON: () => {
        written++;
        return { tick: 1 };
      },
    };
    const built = modeFrames("replay", [
      { topic: "vessel.orbit", validAt: 1000, payload: orbit(700_000) },
    ]);
    if (!("frames" in built)) throw new Error(built.refused);
    const world = {
      isWorld: (topic: string) => topic === "world.tick",
      held: [{ topic: "world.tick", payload, meta: { source: "game" } }],
    };
    for (let i = 0; i < 3; i++) {
      buildModeLayer(
        { mode: "replay", entry: 1, modelled: false, frames: built.frames },
        world,
      );
    }
    expect(written).toBe(1);
  });

  it("reads a held frame once when the layer is built in slices again", async () => {
    const built = modeFrames("replay", [
      { topic: "vessel.orbit", validAt: 1000, payload: orbit(700_000) },
    ]);
    if (!("frames" in built)) throw new Error(built.refused);
    const world = {
      isWorld: (topic: string) => topic === "world.tick",
      held: [
        {
          topic: "world.tick",
          payload: { marker: "held-world-frame" },
          meta: { source: "game" },
        },
      ],
    };
    const parse = vi.spyOn(JSON, "parse");
    for (let i = 0; i < 3; i++) {
      await buildModeLayerSliced(
        { mode: "replay", entry: 1, modelled: false, frames: built.frames },
        world,
        () => true,
      );
    }
    const reads = parse.mock.calls.filter(
      ([text]) => typeof text === "string" && text.includes("held-world-frame"),
    ).length;
    parse.mockRestore();
    expect(reads).toBe(1);
  });
});

describe("a mode's store when one Topic's frames end before another's", () => {
  it("reads the earlier Topic as observed between and after its samples", () => {
    const samples = [
      ...[1000, 1001, 1002].map((validAt) => ({
        topic: "vessel.orbit",
        validAt,
        payload: orbit(700_000),
      })),
      ...[1000, 5000].map((validAt) => ({
        topic: "comms.link",
        validAt,
        payload: {
          connected: true,
          routeHome: null,
          meta: { source: "vessel:a" },
        },
      })),
    ];
    const built = modeFrames("planning", samples);
    if (!("frames" in built)) throw new Error(built.refused);
    const overlay = buildModeLayer({
      mode: "planning",
      entry: 1,
      modelled: true,
      frames: built.frames,
    });
    if (!overlay) throw new Error("a layer with samples built no store");
    const states = [1001.5, 3000].map((ut) => {
      overlay.store.clock.scrubTo(ut);
      overlay.store.beginFrame();
      return overlay.store.sampleReading<unknown>("vessel.orbit").state;
    });
    expect(states).toEqual(["observed", "observed"]);
  });

  it("lets the orbit be solved from the layer's own elements at those moments", () => {
    const built = modeFrames("planning", [
      ...[1000, 1001, 1002].map((validAt) => ({
        topic: "vessel.orbit",
        validAt,
        payload: { ...orbit(700_000), timeToAp: 100, timeToPe: 200 },
      })),
      {
        topic: "comms.link",
        validAt: 5000,
        payload: {
          connected: true,
          routeHome: null,
          meta: { source: "vessel:a" },
        },
      },
    ]);
    if (!("frames" in built)) throw new Error(built.refused);
    const overlay = buildModeLayer({
      mode: "planning",
      entry: 1,
      modelled: true,
      frames: built.frames,
    });
    if (!overlay) throw new Error("a layer with samples built no store");
    overlay.store.clock.scrubTo(1500);
    overlay.store.beginFrame();
    const reading =
      overlay.store.sampleReading<ReturnType<typeof orbit>>("vessel.orbit");
    if (reading.state !== "observed") throw new Error(`was ${reading.state}`);
    const solve = solveSelfOrbit(
      reading.value as never,
      reading.reckoning,
      { bodies: [{ index: 1, radius: 600_000 }] } as never,
      value("ut", 1500),
      value("ut", 1500),
    );
    expect(solve).not.toBeNull();
  });

  it("still reads a Topic with no stated reach as held once the cursor is past its last frame", () => {
    const link = (validAt: number) => ({
      topic: "comms.link",
      validAt,
      payload: {
        connected: true,
        routeHome: null,
        meta: { source: "vessel:a" },
      },
    });
    const built = modeFrames("planning", [
      link(1000),
      link(1001),
      link(1002),
      {
        topic: "vessel.orbit",
        validAt: 5000,
        payload: orbit(700_000),
      },
    ]);
    if (!("frames" in built)) throw new Error(built.refused);
    const overlay = buildModeLayer({
      mode: "planning",
      entry: 1,
      modelled: true,
      frames: built.frames,
    });
    if (!overlay) throw new Error("a layer with samples built no store");
    const states = [1001.5, 3000].map((ut) => {
      overlay.store.clock.scrubTo(ut);
      overlay.store.beginFrame();
      return overlay.store.sampleReading<unknown>("comms.link").state;
    });
    expect(states).toEqual(["observed", "held"]);
  });
});
