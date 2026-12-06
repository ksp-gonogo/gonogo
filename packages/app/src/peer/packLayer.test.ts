import { PerfBudget, planningFrames, predictionInput } from "@ksp-gonogo/core";
import {
  type PlanStep,
  type PredictionRun,
  predict,
} from "@ksp-gonogo/prediction";
import { keplerSource } from "@ksp-gonogo/prediction/testing";
import {
  buildModeLayer,
  getModeLayer,
  layerDelta,
  type ModeLayer,
  recordedModeFrames,
  setRelayedModeLayer,
} from "@ksp-gonogo/sitrep-client";
import {
  type EditorCraft,
  type EditorLaunch,
  type EditorParts,
  type EditorPhysics,
  value,
  wrapTopicPayload,
} from "@ksp-gonogo/sitrep-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import scripted from "../../../core/src/planning/__fixtures__/editor-scripted-launch.json";
import twoStage from "../../../core/src/planning/__fixtures__/editor-two-stage.json";
import { PeerClientService } from "./PeerClientService";
import { PeerHostService } from "./PeerHostService";
import {
  canPack,
  joined,
  LAYER_CEILING_BYTES,
  LAYER_PIECE_BYTES,
  pack,
  pieces,
  unpack,
} from "./packLayer";
import type { PeerMessage } from "./protocol";
import type { StationLink } from "./stationLink";

/* The host's budget for everything it sends its stations in one second. */
const BUDGET = 200_000;

const up: PlanStep = {
  id: "up",
  kind: "launch",
  inputs: { heading: value("°", 90), clearAltitude: value("m", 10_000) },
};
const orbit: PlanStep = {
  id: "orbit",
  kind: "reach-orbit",
  inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
};

type Wire = typeof scripted;

/* Each test reads its own copy of a craft, parsed afresh. */
const SCRIPTED = JSON.stringify(scripted);
const TWO_STAGE = JSON.stringify(twoStage);

/** The two-stage craft with three times the upper tank's propellant and twice the lower's, which reaches orbit. */
function orbiter(): Wire {
  const more = (name: string) =>
    name === "fuelTankSmallFlat" ? 3 : name === "fuelTank.long" ? 2 : 1;
  const wire: Wire = JSON.parse(TWO_STAGE);
  for (const part of wire.parts.parts) {
    for (const resource of Object.values(
      part.resources as Record<string, { amount: number; maxAmount: number }>,
    )) {
      resource.amount *= more(part.name);
      resource.maxAmount *= more(part.name);
    }
  }
  return wire;
}

/** The layer the planning source gives the host for a craft's main run, as the message the host sends a station. */
async function firstLayer(wire: Wire, steps: PlanStep[]) {
  const craft = wrapTopicPayload<EditorCraft>(
    "editor.craft",
    wire.craft as never,
  );
  const parts = wrapTopicPayload<EditorParts>(
    "editor.parts",
    wire.parts as never,
  );
  const input = predictionInput(
    craft,
    parts,
    wrapTopicPayload<EditorPhysics>("editor.physics", wire.physics as never),
    wrapTopicPayload<EditorLaunch>("editor.launch", wire.launch as never),
    wire.body,
    steps,
  );
  if (typeof input === "string") throw new Error(input);
  const prediction = await predict(input, { paths: keplerSource, batches: 1 });
  if (!prediction) throw new Error("no prediction");
  const run: PredictionRun = prediction.runs[0];
  const layer: ModeLayer = {
    mode: "planning",
    entry: 1,
    modelled: true,
    revision: 1,
    frames: planningFrames({ baseUt: 50_000, craft, parts, run, steps }).frames,
  };
  const batch: ModeLayer = {
    ...layer,
    runs: prediction.runs.slice(1).map((r) => ({
      weight: 1 / 96,
      samples: r.track.map((p) => ({
        topic: "vessel.flight",
        validAt: 50_000 + p.t,
        payload: {
          latitude: p.latitude,
          longitude: p.longitude,
          altitudeAsl: p.altitude,
        },
      })),
    })),
  };
  return {
    run,
    layers: [layer, batch] as const,
    whole: { type: "mode-layer" as const, layer },
    batch: { type: "mode-layer" as const, ...layerDelta(layer, batch) },
  };
}

describe("a mode's layer packed for a station", () => {
  it("comes out of the pack as it went in", async () => {
    expect(canPack()).toBe(true);
    const message = {
      type: "mode-layer",
      layer: { mode: "planning", entry: 3, frames: ["a", "é", "{}"] },
      reuse: { frames: false, runs: 2 },
    };
    const packed = await pack(message);
    expect(await unpack(packed)).toEqual(message);
    /* Off the data channel the bytes arrive as a plain buffer. */
    expect(await unpack(packed.slice().buffer)).toEqual(message);
  });

  it.each([
    ["the scripted launch", (): Wire => JSON.parse(SCRIPTED), [up]],
    ["the two-stage craft", (): Wire => JSON.parse(TWO_STAGE), [up]],
    ["a flight to orbit", orbiter, [up, orbit]],
  ] as const)(
    "packs %s into small pieces, where plain JSON was several times over the host's budget for a second",
    async (_name, wire, steps) => {
      const { run, whole, batch } = await firstLayer(wire(), [...steps]);
      const plain = JSON.stringify(whole).length;
      const packed = (await pack(whole)).byteLength;
      const batchPlain = JSON.stringify(batch).length;
      const batchPacked = (await pack(batch)).byteLength;
      if (process.env.LAYER_SIZES)
        console.info(
          `LAYER SIZES ${_name}: flight ${run.outcome.kind} at ${run.outcome.t.toFixed(0)} s, ${whole.layer.frames.length} frames, first layer ${plain} bytes plain, ${packed} packed; a batch of 8 runs ${batchPlain} plain, ${batchPacked} packed`,
        );
      expect(plain).toBeGreaterThan(BUDGET * 3);
      expect(batchPacked).toBeLessThan(BUDGET / 2);
      /* What does not fit in one second goes in pieces, each inside the budget with room to spare, a second apart. */
      const cut = pieces(await pack(whole), LAYER_PIECE_BYTES);
      expect(cut).toHaveLength(Math.ceil(packed / LAYER_PIECE_BYTES));
      for (const piece of cut)
        expect(piece.byteLength).toBeLessThanOrEqual(LAYER_PIECE_BYTES);
      expect(LAYER_CEILING_BYTES + LAYER_PIECE_BYTES).toBeLessThan(BUDGET);
      expect(await unpack(joined(cut))).toEqual(whole);
    },
    60_000,
  );
});

describe("the host sending a mode's layer to a station", () => {
  afterEach(() => {
    setRelayedModeLayer(undefined);
    /* The test does not wait out the pauses, so the host's own count of bytes in a real second is not the one to judge by. */
    for (const budget of PerfBudget.getAll()) budget.reset();
  });

  /** The two services joined by a stand-in for the data channel, on a clock the test moves. */
  function joinedUp() {
    const host = new PeerHostService();
    const station = new PeerClientService();
    let clock = 0;
    const sent: { at: number; bytes: number; kind: string }[] = [];
    host.layerNow = () => clock;
    const connection: StationLink = {
      peer: "station-a",
      open: true,
      close: () => {},
      on: () => undefined,
      send: (message: PeerMessage) => {
        sent.push({
          at: clock,
          bytes:
            "gz" in message
              ? message.gz.byteLength
              : JSON.stringify(message).length,
          kind: message.type,
        });
        // biome-ignore lint/complexity/useLiteralKeys: the station's intake is private, and a string key is how a test reaches it
        station["handleMessage"](message);
      },
    };
    // biome-ignore lint/complexity/useLiteralKeys: the host's connections are private, and a string key is how a test reaches them
    host["connections"].add(connection);
    /** The most the host sent in any one second of the test. */
    const worstSecond = () =>
      Math.max(
        0,
        ...sent.map((first) =>
          sent
            .filter((s) => s.at >= first.at && s.at - first.at < 1_000)
            .reduce((n, s) => n + s.bytes, 0),
        ),
      );
    return {
      host,
      sent,
      worstSecond,
      now: () => clock,
      advance: (ms: number) => {
        clock += ms;
      },
    };
  }

  /* A live Topic as the host relays it to a station, padded to the size the game's own payload has. */
  const relayed = (topic: string, bytes: number) =>
    ({
      type: "sitrep-frame",
      message: {
        type: "stream-data",
        topic,
        payload: { filler: "x".repeat(bytes) },
        meta: { validAt: 0 },
      },
    }) as never;

  it("stays inside the budget through an editor revision: the craft's Topics relayed live, the new layer, a change of the run the tiles read, and the batches", async () => {
    const { layers } = await firstLayer(orbiter(), [up, orbit]);
    const { host, sent, worstSecond, now, advance } = joinedUp();
    /*
     * While the host waits for room, time passes and the live game keeps
     * talking: 20 kB a second of ordinary Topics throughout.
     */
    host.layerPause = async (ms) => {
      advance(ms);
      host.broadcast(relayed("vessel.flight", (20_000 * ms) / 1_000));
    };

    /* The part is dropped: the game sends the craft, its parts and its figures, at the sizes it sent them on the rig. */
    host.broadcast(relayed("editor.craft", 4_400));
    host.broadcast(relayed("editor.parts", 29_000));
    host.broadcast(relayed("editor.physics", 30_700));
    /* The prediction's main run, then the host's pick of another run for the tiles, then a batch of runs. */
    host.setModeLayer(layers[0]);
    await host["layerQueue"];
    host.setModeLayer({
      ...layers[0],
      revision: 2,
      frames: [...layers[0].frames],
    });
    await host["layerQueue"];
    host.setModeLayer({ ...layers[1], revision: 2 });
    await vi.waitFor(() => expect(getModeLayer()?.runs).toHaveLength(8), {
      timeout: 30_000,
    });

    const layerBytes = sent
      .filter((s) => s.kind === "mode-layer-packed")
      .reduce((n, s) => n + s.bytes, 0);
    if (process.env.LAYER_SIZES)
      console.info(
        `LAYER PACING ${layerBytes} bytes of layer in ${sent.filter((s) => s.kind === "mode-layer-packed").length} pieces over ${(now() / 1_000).toFixed(1)} s; the busiest second carried ${worstSecond()} bytes`,
      );
    /* Two layers of about 395 kB and a batch were sent, and no second carried the budget. */
    expect(layerBytes).toBeGreaterThan(800_000);
    expect(worstSecond()).toBeLessThan(BUDGET);
    /* The station ends with the layer whole. */
    expect(getModeLayer()?.revision).toBe(2);
    expect(getModeLayer()?.frames).toEqual(layers[1].frames);
    expect(getModeLayer()?.runs?.[0].samples).toEqual(
      layers[1].runs?.[0].samples,
    );
  }, 60_000);

  it("sends a short flight at once when nothing else is going out, and still sends when the host never has room", async () => {
    const { layers } = await firstLayer(JSON.parse(SCRIPTED), [up]);
    /* The climb alone: the whole flight, with its minutes under the parachute, is over the ceiling. */
    const short = { ...layers[0], frames: layers[0].frames?.slice(0, 1_500) };
    const quiet = joinedUp();
    quiet.host.layerPause = async (ms) => quiet.advance(ms);
    quiet.host.setModeLayer(short);
    await vi.waitFor(() =>
      expect(getModeLayer()?.frames).toEqual(short.frames),
    );
    /* Under the ceiling, so no piece waits. */
    expect(quiet.now()).toBe(0);
    expect(quiet.worstSecond()).toBeLessThan(BUDGET);

    setRelayedModeLayer(undefined);
    const crowded = joinedUp();
    /* A host already sending more than the ceiling every second: each piece gives up waiting after five seconds. */
    crowded.host.layerPause = async (ms) => {
      crowded.advance(ms);
      crowded.host.broadcast(relayed("vessel.flight", (180_000 * ms) / 1_000));
    };
    crowded.host.broadcast(relayed("vessel.flight", 180_000));
    crowded.host.setModeLayer(layers[0]);
    await vi.waitFor(
      () => expect(getModeLayer()?.frames).toEqual(layers[0].frames),
      { timeout: 30_000 },
    );
    expect(crowded.now()).toBeGreaterThan(5_000);
  }, 60_000);

  /*
   * A station's pane waits until it holds a layer of the entry the mode is in.
   * Layers of an earlier entry are of no use to it, so the time to that first
   * layer must not grow with how many of them were set. The bound is the
   * layer's own time under the ceiling, about 3.5 s, and one full window.
   */
  const LONGEST_FOR_A_NEW_ENTRY_MS = 5_000;

  it("gives a station the first layer of a new entry without sending the earlier entry's layers still waiting", async () => {
    const { layers } = await firstLayer(orbiter(), [up, orbit]);
    const { host, worstSecond, now, advance } = joinedUp();
    host.layerPause = async (ms) => {
      advance(ms);
      host.broadcast(relayed("vessel.flight", (20_000 * ms) / 1_000));
    };
    for (const revision of [1, 2, 3, 4])
      host.setModeLayer({
        ...layers[0],
        revision,
        frames: [...layers[0].frames],
      });
    host.setModeLayer(null);
    host.setModeLayer({ ...layers[0], entry: 2 });
    await vi.waitFor(() => expect(getModeLayer()?.entry).toBe(2), {
      timeout: 30_000,
    });
    expect(now()).toBeLessThan(LONGEST_FOR_A_NEW_ENTRY_MS);
    expect(worstSecond()).toBeLessThan(BUDGET);
  }, 60_000);

  it("leaves off a layer part way through its pieces once the mode is in a new entry", async () => {
    const { layers } = await firstLayer(orbiter(), [up, orbit]);
    const { host, sent, worstSecond, now, advance } = joinedUp();
    let entered: number | undefined;
    host.layerPause = async (ms) => {
      advance(ms);
      host.broadcast(relayed("vessel.flight", (20_000 * ms) / 1_000));
      if (entered !== undefined) return;
      entered = now();
      host.setModeLayer(null);
      host.setModeLayer({ ...layers[0], entry: 2 });
    };
    host.setModeLayer(layers[0]);
    await vi.waitFor(() => expect(getModeLayer()?.entry).toBe(2), {
      timeout: 30_000,
    });
    const took = now() - (entered ?? 0);
    expect(took).toBeLessThan(LONGEST_FOR_A_NEW_ENTRY_MS);
    expect(worstSecond()).toBeLessThan(BUDGET);
    const pieceCount = pieces(
      await pack({ type: "mode-layer", layer: layers[0] }),
      LAYER_PIECE_BYTES,
    ).length;
    expect(
      sent.filter((s) => s.kind === "mode-layer-packed").length,
    ).toBeLessThan(pieceCount * 2);
    expect(getModeLayer()?.frames).toEqual(layers[0].frames);
  }, 60_000);

  it("gives a station a layer it replays from its summary, its frames as the host stamped them before, through a batch that leaves the frames out", async () => {
    const { run, layers } = await firstLayer(JSON.parse(SCRIPTED), [up]);
    const craft = wrapTopicPayload<EditorCraft>(
      "editor.craft",
      JSON.parse(SCRIPTED).craft,
    );
    const parts = wrapTopicPayload<EditorParts>(
      "editor.parts",
      JSON.parse(SCRIPTED).parts,
    );
    const ask = { baseUt: 50_000, craft, parts, run, steps: [up] };
    const stamped = planningFrames({ ...ask, mode: "planning" });
    const today = recordedModeFrames("planning", planningFrames(ask).frames);
    expect(stamped.frames).toEqual(today);
    const layer: ModeLayer = {
      ...layers[0],
      frames: stamped.frames,
      ...(stamped.summary ? { summary: stamped.summary } : {}),
    };
    const quiet = joinedUp();
    quiet.host.layerPause = async (ms) => quiet.advance(ms);
    quiet.host.setModeLayer(layer);
    await quiet.host["layerQueue"];
    quiet.host.setModeLayer({ ...layers[1], ...layer, runs: layers[1].runs });
    await vi.waitFor(() => expect(getModeLayer()?.runs).toHaveLength(8), {
      timeout: 30_000,
    });
    const held = getModeLayer();
    expect(held?.frames).toEqual(today);
    expect(held?.summary).toEqual(stamped.summary);
    /* Replayed from the summary, the store reads what it reads from the frames read one by one. */
    /* The live game holds one world Topic the frames carry and one they do not, which the layer borrows from its first moment on. */
    const world = {
      isWorld: () => true,
      held: [
        { topic: "vessel.orbit", payload: {}, meta: { validAt: 0 } },
        {
          topic: "trackingStation.bodies",
          payload: { bodies: [] },
          meta: { validAt: 0 },
        },
      ],
    };
    const fromSummary = held && buildModeLayer(held, world);
    const { summary: _s, ...unsummed } = held ?? layer;
    const fromFrames = buildModeLayer(unsummed, world);
    const borrowed = (overlay: typeof fromFrames) =>
      overlay?.store
        .sampleRange("trackingStation.bodies", 0, Number.POSITIVE_INFINITY)
        ?.map((x) => x.validAt);
    expect(borrowed(fromFrames)).toEqual([50_000]);
    expect(borrowed(fromSummary)).toEqual(borrowed(fromFrames));
    const at = 50_000 + run.outcome.t / 2;
    for (const overlay of [fromSummary, fromFrames]) {
      overlay?.store.clock.scrubTo(at);
      overlay?.store.beginFrame();
    }
    expect(fromSummary?.store.sampleReading("vessel.flight")).toEqual(
      fromFrames?.store.sampleReading("vessel.flight"),
    );
    const orbits = (overlay: typeof fromFrames) =>
      overlay?.store.sampleRange("vessel.orbit", 0, Number.POSITIVE_INFINITY)
        ?.length;
    expect(orbits(fromFrames)).toBeGreaterThan(10);
    expect(orbits(fromSummary)).toBe(orbits(fromFrames));
  }, 60_000);
});
