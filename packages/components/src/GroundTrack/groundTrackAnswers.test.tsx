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
import { afterEach, describe, expect, it } from "vitest";
import orbiting from "./__fixtures__/kerbin-lko-equator.json";
import { useGroundTrackPrediction } from "./useGroundTrackPrediction";
import { useMapTelemetry } from "./useMapTelemetry";

const taken = orbiting._stream.pinnedUt ?? 100;

let segments = 0;

function Probe() {
  const telemetry = useMapTelemetry(undefined);
  const { predictionSegments } = useGroundTrackPrediction({
    enabled: telemetry.predictable,
    trajectory: telemetry.trajectory,
    orbitPatches: telemetry.orbitPatches,
    maneuverNodes: telemetry.maneuverNodes,
    targetBodyId: telemetry.targetBodyId,
    universalTime: telemetry.universalTime,
  });
  segments = predictionSegments.length;
  return null;
}

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** The orbit as the game refits it under physics: the same conic, its epoch and mean anomaly at epoch moved on by `seconds`. */
function refit(
  seconds: number,
): Record<string, unknown> & { patches: Record<string, unknown>[] } {
  const emit = orbiting._stream.emits.find((e) => e.channel === "vessel.orbit");
  const orbit = emit?.value as Record<string, unknown> & {
    patches: Record<string, unknown>[];
    epoch: number;
  };
  const moved = (p: Record<string, unknown>) => ({
    ...p,
    epoch: taken + seconds,
    meanAnomalyAtEpoch: (2 * Math.PI * seconds) / 1895.527,
  });
  return { ...moved(orbit), patches: orbit.patches.map(moved) };
}

function mount() {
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
  const frame = async () => {
    clock.emitFrame();
    store.beginFrame();
    await nextFrame();
  };
  let last = taken;
  const deliver = async (at: number, orbit?: Record<string, unknown>) => {
    await act(async () => {
      for (const emit of orbiting._stream.emits) {
        const value =
          emit.channel === "vessel.orbit" && orbit ? orbit : emit.value;
        transport.emit(emit.channel, value, { validAt: at, deliveredAt: at });
      }
      wall.advanceBy(at - last);
      last = at;
      await frame();
    });
    await act(async () => {
      await frame();
    });
  };
  return { deliver };
}

afterEach(() => {
  act(() => setPathSource(undefined));
});

/** Waits out the pause between two rounds, so the ask it leads to lands inside the test. */
const rested = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1100));
  });

describe("the predicted ground track", () => {
  it("stays drawn while the game refits the craft's orbit on every sample", async () => {
    setPathSource(pathSourceStandIn);
    const { deliver } = mount();
    await deliver(taken);
    expect(segments).toBeGreaterThan(0);
    for (let i = 1; i <= 3; i++) {
      await deliver(taken + i / 4, refit(i / 4));
      expect(segments).toBeGreaterThan(0);
    }
  });

  // A save that has not unlocked patched conics reports one patch with no window: it starts and ends at zero.
  it("is drawn for a patch no patched conic solver has given a window", async () => {
    setPathSource(pathSourceStandIn);
    const { deliver } = mount();
    const orbit = refit(0);
    const [first] = orbit.patches;
    await deliver(taken, {
      ...orbit,
      patches: [
        {
          ...first,
          startUt: 0,
          endUt: 0,
          patchStartTransition: 0,
          patchEndTransition: 0,
        },
      ],
    });
    expect(segments).toBeGreaterThan(0);
    await rested();
  });

  it("is asked for again after an ask that failed", async () => {
    let fail = true;
    const flaky: PathSource = {
      paths: (asks) =>
        fail
          ? Promise.reject(new Error("the link dropped"))
          : pathSourceStandIn.paths(asks),
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    };
    setPathSource(flaky);
    const { deliver } = mount();
    await deliver(taken);
    expect(segments).toBe(0);
    fail = false;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });
    await deliver(taken + 0.25);
    expect(segments).toBeGreaterThan(0);
  });

  it("is asked for again after an ask the link lost, which answers with nothing", async () => {
    let lost = true;
    setPathSource({
      paths: (asks) =>
        lost ? Promise.resolve(undefined) : pathSourceStandIn.paths(asks),
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    });
    const { deliver } = mount();
    await deliver(taken);
    expect(segments).toBe(0);
    lost = false;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });
    await deliver(taken + 0.25);
    expect(segments).toBeGreaterThan(0);
    await rested();
  });

  it("stays drawn when the link loses the ask for a refitted orbit", async () => {
    let lost = false;
    setPathSource({
      paths: (asks) =>
        lost ? Promise.resolve(undefined) : pathSourceStandIn.paths(asks),
      bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
    });
    const { deliver } = mount();
    await deliver(taken);
    expect(segments).toBeGreaterThan(0);
    lost = true;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });
    await deliver(taken + 0.25, refit(0.25));
    await deliver(taken + 0.5, refit(0.25));
    expect(segments).toBeGreaterThan(0);
    await rested();
  });

  it("is not drawn from the answers of the game before once another game gives the paths", async () => {
    setPathSource(pathSourceStandIn);
    const { deliver } = mount();
    await deliver(taken);
    expect(segments).toBeGreaterThan(0);
    await rested();

    act(() => {
      setPathSource(undefined);
      setPathSource({
        paths: () => Promise.resolve(undefined),
        bodies: (ask, listed) => pathSourceStandIn.bodies(ask, listed),
      });
    });
    await deliver(taken + 0.25);
    expect(segments).toBe(0);
    await rested();
  });
});
