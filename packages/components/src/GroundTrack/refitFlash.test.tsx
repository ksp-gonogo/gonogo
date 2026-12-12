import {
  DYNAMIC_WHOLE_TOPIC_PREFIXES,
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import { type PathSource, setPathSource } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  createFakeWallClock,
  pathSourceStandIn,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render } from "@ksp-gonogo/test-utils";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import orbiting from "./__fixtures__/kerbin-lko-equator.json";
import { useGroundTrackPrediction } from "./useGroundTrackPrediction";
import { useMapTelemetry } from "./useMapTelemetry";

const ANSWER_MS = 150;

const slowSource: PathSource = {
  paths: async (asks) => {
    await new Promise((r) => setTimeout(r, ANSWER_MS));
    return pathSourceStandIn.paths(asks);
  },
  bodies: async (ask, listed) => {
    await new Promise((r) => setTimeout(r, ANSWER_MS));
    return pathSourceStandIn.bodies(ask, listed);
  },
};

let drawn = 0;
let repaint = () => {};
const seen: number[] = [];

function Probe() {
  /* The widget repaints on every frame for its marker, so the hook is read far more often than its inputs move. */
  const [, tick] = useState(0);
  repaint = () => tick((n) => n + 1);
  const telemetry = useMapTelemetry(undefined);
  const { predictionSegments } = useGroundTrackPrediction({
    enabled: telemetry.predictable,
    trajectory: telemetry.trajectory,
    orbitPatches: telemetry.orbitPatches,
    maneuverNodes: telemetry.maneuverNodes,
    targetBodyId: telemetry.targetBodyId,
    universalTime: telemetry.universalTime,
  });
  drawn = predictionSegments.length;
  seen.push(drawn);
  return null;
}

/** Waits a moment and repaints, as the widget does on each frame, inside the act scope the caller holds open. */
async function pause(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise((r) => setTimeout(r, 16));
    repaint();
  }
}

const frameOf = () =>
  new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/** The orbit as the mod resends it every sample: the same conic, refitted to the sample's own instant. */
function refitAt(dt: number) {
  const orbit = orbiting._stream.emits.find((e) => e.channel === "vessel.orbit")
    ?.value as {
    epoch: number;
    meanAnomalyAtEpoch: number;
    patches: { epoch: number; meanAnomalyAtEpoch: number; period: number }[];
  };
  const period = orbit.patches[0].period;
  const ma = (dt * 2 * Math.PI) / period;
  return {
    ...orbit,
    epoch: orbit.epoch + dt,
    meanAnomalyAtEpoch: orbit.meanAnomalyAtEpoch + ma,
    patches: orbit.patches.map((p) => ({
      ...p,
      epoch: p.epoch + dt,
      meanAnomalyAtEpoch: p.meanAnomalyAtEpoch + ma,
    })),
  };
}

describe("GroundTrack's predicted track while the mod refits the orbit each sample", () => {
  beforeEach(() => setPathSource(slowSource));
  afterEach(() => {
    act(() => setPathSource(undefined));
  });

  it("stays drawn once it has been drawn", async () => {
    seen.length = 0;
    const wall = createFakeWallClock();
    const transport = new StubTransport();
    const client = new TelemetryClient(transport);
    const clock = new ViewClock({
      nowWall: wall.now,
      warpRate: () => 1,
      delaySeconds: () => 0,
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
    const taken = orbiting._stream.pinnedUt ?? 100;
    const frame = async () => {
      clock.emitFrame();
      store.beginFrame();
      await frameOf();
    };
    await act(async () => {
      for (const emit of orbiting._stream.emits)
        transport.emit(emit.channel, emit.value, {
          validAt: taken,
          deliveredAt: taken,
        });
      await frame();
    });
    for (let i = 0; i < 40 && drawn === 0; i++)
      await act(async () => {
        await pause();
        wall.advanceBy(0.05);
        await frame();
      });
    expect(drawn).toBeGreaterThan(0);
    const from = seen.length;
    for (let s = 1; s <= 4; s++) {
      await act(async () => {
        const validAt = taken + s * 1.1;
        wall.advanceBy(0.05);
        transport.emit("vessel.orbit", refitAt(s * 1.1), {
          validAt,
          deliveredAt: validAt,
        });
        await frame();
      });
      for (let i = 0; i < 22; i++)
        await act(async () => {
          await pause();
          wall.advanceBy(0.05);
          await frame();
        });
    }
    /* The last answers land inside a scope, not after the body returns. */
    await act(async () => {
      await new Promise((r) => setTimeout(r, ANSWER_MS * 3));
    });
    expect(seen.slice(from).filter((n) => n === 0).length).toBe(0);
  }, 30_000);
});
