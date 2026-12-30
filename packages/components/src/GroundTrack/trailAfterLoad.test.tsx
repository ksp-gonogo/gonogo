import { makeMeta } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, renderHook } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { renderOverRestart } from "../test/renderOverRestart";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { useMapTelemetry } from "./useMapTelemetry";
import { useTrajectoryBuffer } from "./useTrajectoryBuffer";

const FLOWN = 40;
const SAVED_AT = 20;
const TOPICS = ["vessel.flight", "vessel.identity", "trackingStation.bodies"];

/** Wires the buffer to the stream the way the widget does. */
function useWidgetTrail(trajectoryLength: number) {
  const telemetry = useMapTelemetry(undefined);
  return useTrajectoryBuffer({
    lat: telemetry.lat?.magnitude,
    lon: telemetry.lon?.magnitude,
    altSea: telemetry.altSea,
    q: telemetry.q,
    mach: telemetry.mach,
    speed: telemetry.speed,
    vSpeed: telemetry.vSpeed,
    trajectoryLength,
    track: `${telemetry.vesselId ?? ""} over ${telemetry.targetBodyId ?? ""}`,
  });
}

function flightPayload(longitude: number) {
  return {
    latitude: 0,
    longitude,
    altitudeAsl: 1000,
    dynamicPressureKPa: 0,
    mach: 0,
    surfaceSpeed: 100,
    verticalSpeed: 10,
  };
}

/**
 * A craft flown east for forty seconds, then a quickload to the save made at
 * twenty, from where it is flown west. `delaySeconds` is the signal delay the
 * screen is under, which decides whether the readings blank during the load.
 */
function flyLoadFly(delaySeconds: number) {
  const fixture = setupStreamFixture({
    pinnedUt: 0,
    suspendFrames: true,
    delaySeconds,
  });
  render(<fixture.Provider>{null}</fixture.Provider>);
  for (const topic of TOPICS) fixture.client.subscribe(topic, () => {});
  act(() => {
    emitAt(fixture, KERBIN);
    for (let i = 1; i <= FLOWN; i++) {
      fixture.emit("vessel.flight", flightPayload(i), {
        validAt: i,
        deliveredAt: i * 1000,
      });
    }
    fixture.scrubTo(FLOWN);
  });
  const { result } = renderHook(() => useWidgetTrail(2000), {
    wrapper: fixture.Provider,
  });
  const before = result.current.trajectoryRef.current.map((p) => p.lon);

  const onNewTimeline: typeof fixture = {
    ...fixture,
    emit: (topic, payload, meta) =>
      fixture.emit(topic, payload, { ...meta, timelineEpoch: 1 }),
  };
  act(() => {
    fixture.transport.emitRaw({
      type: "game-state",
      state: "loading",
      scene: "FLIGHT",
    } as never);
    for (const topic of TOPICS) {
      fixture.transport.emitRaw({
        type: "event",
        topic,
        name: "timeline-reset",
        keptThroughUt: SAVED_AT,
        meta: makeMeta({ timelineEpoch: 1, validAt: SAVED_AT }),
      } as never);
    }
    fixture.emitFrame();
    fixture.transport.emitRaw({
      type: "game-state",
      state: "ready",
      scene: "FLIGHT",
    } as never);
    fixture.emitFrame();
  });
  act(() => {
    emitAt(onNewTimeline, KERBIN, undefined, SAVED_AT);
    for (let i = 1; i <= 5; i++) {
      onNewTimeline.emit("vessel.flight", flightPayload(SAVED_AT - i), {
        validAt: SAVED_AT + i,
        deliveredAt: (SAVED_AT + i) * 1000,
      });
    }
    fixture.scrubTo(SAVED_AT + 5);
  });
  return {
    before,
    after: result.current.trajectoryRef.current.map((p) => p.lon),
  };
}

/** The positions flown east after the save, which the load took back. */
const abandoned = (lons: number[]) => lons.filter((lon) => lon > SAVED_AT);

describe("the flown trail after a quickload to an earlier save", () => {
  it("held the whole flight before the load", () => {
    expect(flyLoadFly(0).before).toHaveLength(FLOWN);
  });

  it("draws none of the abandoned flight with no signal delay", () => {
    const { after } = flyLoadFly(0);
    expect(abandoned(after)).toEqual([]);
    expect(after.at(-1)).toBe(SAVED_AT - 5);
  });

  it("draws none of the abandoned flight under a signal delay", () => {
    const { after } = flyLoadFly(30);
    expect(abandoned(after)).toEqual([]);
    expect(after.at(-1)).toBe(SAVED_AT - 5);
  });
});

describe("the flown trail after a restart of the game", () => {
  it("draws none of the flight of the game before, though the craft and the body are the same", () => {
    const flying = (from: number, to: number) => {
      const fixture = setupStreamFixture({ pinnedUt: 0, suspendFrames: true });
      const fly = () => {
        for (const topic of TOPICS) fixture.client.subscribe(topic, () => {});
        act(() => {
          emitAt(fixture, KERBIN, undefined, from);
          for (let i = from + 1; i <= to; i++) {
            fixture.emit("vessel.flight", flightPayload(i), {
              validAt: i,
              deliveredAt: i * 1000,
            });
          }
          fixture.scrubTo(to);
        });
      };
      return { fixture, fly };
    };
    let trail: { lon: number }[] = [];
    function Probe() {
      trail = useWidgetTrail(2000).trajectoryRef.current;
      return null;
    }
    const before = flying(0, FLOWN);
    const { restart } = renderOverRestart(<Probe />, before.fixture);
    before.fly();
    expect(trail.some((p) => p.lon === FLOWN)).toBe(true);

    const after = flying(100, 105);
    restart(after.fixture);
    after.fly();
    expect(trail.at(-1)?.lon).toBe(105);
    expect(trail.filter((p) => p.lon <= FLOWN)).toEqual([]);
  });
});
