import { PerfBudget } from "@ksp-gonogo/core";
import {
  DYNAMIC_WHOLE_TOPIC_PREFIXES,
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  type CoastAsk,
  type PathSource,
  setPathSource,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  createFakeWallClock,
  pathSourceStandIn,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import launchpad from "./__fixtures__/kerbin-launchpad.json";
import orbiting from "./__fixtures__/kerbin-lko-equator.json";
import { GROUND_TRACK_PATH_ASKS } from "./groundTrackPaths";
import { useGroundTrackPrediction } from "./useGroundTrackPrediction";
import { useMapTelemetry } from "./useMapTelemetry";

/** The rig's light-time, so the modelled position is asked for as well as the track. */
const DELAY = 40;

interface Scene {
  _stream: { emits: { channel: string; value: unknown }[]; pinnedUt?: number };
}

/**
 * The launchpad scene with the patch KSP sends for an active craft even on the
 * ground: its elements as they stand, starting at the sample and running one
 * period. The conic falls through the surface at once, so there is a patch
 * chain and no track.
 */
function onTheGroundWithItsPatch(): Scene {
  const emits = launchpad._stream.emits.map((emit) => {
    if (emit.channel !== "vessel.orbit") return emit;
    const orbit = emit.value as {
      sma: number;
      ecc: number;
      mu: number;
      epoch: number;
    };
    const period = 2 * Math.PI * Math.sqrt(orbit.sma ** 3 / orbit.mu);
    return {
      ...emit,
      value: {
        ...orbit,
        patches: [
          {
            ...orbit,
            period,
            startUt: orbit.epoch,
            endUt: orbit.epoch + period,
            patchStartTransition: 0,
            patchEndTransition: 1,
            peA: orbit.sma * (1 - orbit.ecc) - 600_000,
            apA: orbit.sma * (1 + orbit.ecc) - 600_000,
            semiLatusRectum: orbit.sma * (1 - orbit.ecc ** 2),
            semiMinorAxis: orbit.sma * Math.sqrt(1 - orbit.ecc ** 2),
            referenceBody: "Kerbin",
            referenceBodyIndex: 1,
          },
        ],
      },
    };
  });
  return { _stream: { ...launchpad._stream, emits } };
}

/** The payload as a record, so a fixture can read and extend it without a cast. */
function asRecord(payload: unknown): Record<string, unknown> {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("the fixture payload is not an object");
  }
  return Object.fromEntries(Object.entries(payload));
}

/** A number field of a fixture payload. */
function numberField(payload: Record<string, unknown>, key: string): number {
  const field = payload[key];
  if (typeof field !== "number") {
    throw new Error(`the fixture orbit has no numeric ${key}`);
  }
  return field;
}

/** The equatorial orbit with five planned burns, each a circular post-burn patch a little further along. */
function withFiveNodes(scene: Scene): Scene {
  const orbit = asRecord(
    scene._stream.emits.find((e) => e.channel === "vessel.orbit")?.value,
  );
  const epoch = numberField(orbit, "epoch");
  const mu = numberField(orbit, "mu");
  const nodes = [1, 2, 3, 4, 5].map((n) => {
    const ut = epoch + n * 600;
    const sma = 685_000 + n * 1000;
    const period = 2 * Math.PI * Math.sqrt(sma ** 3 / mu);
    return {
      id: `node-${n}`,
      ut,
      ignitionUt: ut - 20,
      cutoffUt: ut + 20,
      frame: 0,
      dvRadial: 0,
      dvNormal: 0,
      dvPrograde: 100 * n,
      dvTotal: 100 * n,
      patches: [
        {
          sma,
          ecc: 0,
          inc: 0,
          lan: 0,
          argPe: 0,
          meanAnomalyAtEpoch: 0,
          epoch: ut,
          period,
          startUt: ut,
          endUt: ut + period,
          patchStartTransition: 4,
          patchEndTransition: 1,
          peA: sma - 600_000,
          apA: sma - 600_000,
          semiLatusRectum: sma,
          semiMinorAxis: sma,
          referenceBody: "Kerbin",
          referenceBodyIndex: 1,
          closestEncounterBody: null,
          mu,
        },
      ],
    };
  });
  return {
    _stream: {
      ...scene._stream,
      emits: [
        ...scene._stream.emits,
        { channel: "vessel.maneuver", value: { nodes, planner: "stock" } },
      ],
    },
  };
}

/** The scene with the provider stating how far its conic can drift, so the modelled position carries a spread. */
function withDeparture(scene: Scene): Scene {
  const emits = scene._stream.emits.map((emit) => {
    if (emit.channel !== "vessel.orbit") return emit;
    const orbit = asRecord(emit.value);
    return {
      ...emit,
      value: {
        ...orbit,
        horizon: {
          ...asRecord(orbit.horizon),
          departure: [
            {
              untilUt: 1e9,
              metres: 10,
              metresPerSecond: 0.01,
            },
          ],
        },
      },
    };
  });
  return { _stream: { ...scene._stream, emits } };
}

let segments = 0;
let maneuverTracks = 0;

/** The map's own reads and its prediction, wired as `GroundTrack` wires them. */
function Probe() {
  const telemetry = useMapTelemetry(undefined);
  const { predictionSegments, maneuverSegments } = useGroundTrackPrediction({
    enabled: telemetry.predictable,
    trajectory: telemetry.trajectory,
    orbitPatches: telemetry.orbitPatches,
    maneuverNodes: telemetry.maneuverNodes,
    targetBodyId: telemetry.targetBodyId,
    universalTime: telemetry.universalTime,
  });
  segments = predictionSegments.length;
  maneuverTracks = maneuverSegments.filter((m) => m.length > 0).length;
  return null;
}

/** See `useModelledPosition.test.tsx`: the provider books a store frame on the next animation frame, which has to land inside `act`. */
function scheduledFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

/**
 * Mounts the map's reads over a scene delivered once, then renders `frames`
 * more frames a sixtieth of a second apart with nothing new arriving, and
 * answers how many times the modelled position was solved and the track was
 * asked of the provider across those frames.
 */
async function predictionsOverIdleFrames(
  scene: Scene,
  frames: number,
  warp = 1,
  settle = true,
): Promise<{ solves: number; asks: number }> {
  const budget = PerfBudget.getAll().find((b) =>
    b.name.startsWith("predictGroundTrack"),
  );
  if (!budget)
    throw new Error("the predictGroundTrack budget is not registered");
  const wall = createFakeWallClock();
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => warp,
    delaySeconds: () => DELAY,
  });
  const store = new TimelineStore(clock, {
    dynamicWholeTopicPrefixes: DYNAMIC_WHOLE_TOPIC_PREFIXES,
  });
  clock.suspendFrames();
  render(
    <TelemetryProvider client={client} store={store}>
      <Probe />
    </TelemetryProvider>,
  );
  const taken = scene._stream.pinnedUt ?? 100;
  const frame = async () => {
    clock.emitFrame();
    store.beginFrame();
    await scheduledFrame();
  };
  await act(async () => {
    for (const emit of scene._stream.emits) {
      transport.emit(emit.channel, emit.value, {
        validAt: taken,
        deliveredAt: taken + DELAY,
      });
    }
    await frame();
  });
  // One more frame to let the first solve settle, then count from a clean window.
  await act(async () => {
    wall.advanceBy(1 / 60);
    await frame();
  });
  if (settle) {
    budget.reset();
    GROUND_TRACK_PATH_ASKS.reset();
  }
  for (let i = 0; i < frames; i++) {
    await act(async () => {
      wall.advanceBy(1 / 60);
      // Under warp the mod keeps sampling at 4 Hz, each sample further along universal time.
      if (warp > 1 && i % 15 === 0) {
        const validAt = taken + ((i + 1) / 60) * warp;
        for (const emit of scene._stream.emits) {
          if (emit.channel !== "vessel.flight") continue;
          transport.emit(emit.channel, emit.value, {
            validAt,
            deliveredAt: validAt + DELAY,
          });
        }
      }
      await frame();
    });
  }
  return {
    solves: budget.windowTotal(),
    asks: GROUND_TRACK_PATH_ASKS.windowTotal(),
  };
}

describe("GroundTrack's ground track prediction", () => {
  beforeEach(() => setPathSource(pathSourceStandIn));
  afterEach(() => {
    act(() => setPathSource(undefined));
  });

  it("is not asked for again on a frame whose inputs have not changed", async () => {
    // Thirty frames is half a second: the one-second bucket can turn over once, and nothing else has moved.
    const { solves, asks } = await predictionsOverIdleFrames(orbiting, 30);
    expect(segments).toBeGreaterThan(0);
    expect(asks).toBe(0);
    expect(solves).toBeLessThanOrEqual(2);
  });

  it("is asked for well inside its budget at 100x warp, the track cut to the view time from what was answered", async () => {
    // One second of frames with universal time running a hundred times faster: a one-second bucket would turn over every frame or two.
    const { solves, asks } = await predictionsOverIdleFrames(orbiting, 60, 100);
    expect(segments).toBeGreaterThan(0);
    expect(solves).toBeGreaterThan(0);
    expect(asks).toBeLessThanOrEqual(1);
    // The modelled position solves on a held bucket, and again on each of the four samples a second.
    expect(solves).toBeLessThanOrEqual(15);
  });

  it("asks for five planned burns' tracks in the same round as the track ahead, at 100x warp", async () => {
    const { solves, asks } = await predictionsOverIdleFrames(
      withFiveNodes(orbiting),
      60,
      100,
    );
    expect(maneuverTracks).toBe(5);
    expect(asks).toBeLessThanOrEqual(1);
    expect(solves).toBeLessThanOrEqual(15);
  });

  it("stays under its budget at 100x warp from the first frame after mount, with five maneuver nodes", async () => {
    const { solves, asks } = await predictionsOverIdleFrames(
      withFiveNodes(orbiting),
      60,
      100,
      false,
    );
    expect(maneuverTracks).toBe(5);
    expect(asks).toBeLessThanOrEqual(GROUND_TRACK_PATH_ASKS.threshold);
    expect(solves).toBeLessThanOrEqual(15);
  });

  it("with a stated departure, one tile with five nodes stays near twenty a second, with the track held on the marker's clock at 100x warp", async () => {
    const { solves } = await predictionsOverIdleFrames(
      withDeparture(withFiveNodes(orbiting)),
      60,
      100,
    );
    expect(solves).toBeLessThanOrEqual(20);
  });

  it("is not asked for at all while the craft is on the ground, where there is no track to lay", async () => {
    const { solves, asks } = await predictionsOverIdleFrames(
      onTheGroundWithItsPatch(),
      30,
    );
    expect(segments).toBe(0);
    expect(solves).toBe(0);
    expect(asks).toBe(0);
  });

  it("does not ask again for a track whose first state falls after the instant asked from", async () => {
    const asked: CoastAsk[][] = [];
    const lateStart: PathSource = {
      paths: async (asks) => {
        asked.push([...asks]);
        const answers = (await pathSourceStandIn.paths(asks)) ?? [];
        return answers.map((answer) =>
          answer === undefined || answer.kind === "refused"
            ? answer
            : { ...answer, states: answer.states.slice(1) },
        );
      },
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    };
    setPathSource(lateStart);
    await predictionsOverIdleFrames(orbiting, 30);
    const first = asked.length;
    expect(first).toBeGreaterThan(0);
    // Three pauses between rounds with the view time where it is: a track still taken for uncovered would be asked for in each.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3500));
    });
    expect(asked.length).toBe(first);
  });
});
