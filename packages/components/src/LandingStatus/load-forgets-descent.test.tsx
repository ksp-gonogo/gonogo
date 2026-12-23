import { act, makeMeta, renderHook } from "@ksp-gonogo/sitrep-sdk/testing";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { useLandingModel } from "./useLandingModel";

const IDENTITY = { vesselId: "lander", name: "Lander", vesselType: 0 };

describe("a load back onto the same craft", () => {
  it("starts the descent trend and the held touchdown speed over", () => {
    const fixture = setupStreamFixture({ suspendFrames: true, pinnedUt: 100 });
    const { result } = renderHook(() => useLandingModel(), {
      wrapper: fixture.Provider,
    });
    act(() => {
      fixture.emit("vessel.identity", IDENTITY, { validAt: 100 });
      fixture.emit("vessel.flight", { verticalSpeed: -80 }, { validAt: 100 });
    });
    expect(result.current.descentHistory).toContain(-80);

    act(() => {
      fixture.emit("vessel.identity", IDENTITY, {
        validAt: 100,
        timelineEpoch: 1,
      });
      fixture.emit(
        "vessel.flight",
        { verticalSpeed: -2 },
        { validAt: 100, timelineEpoch: 1 },
      );
    });

    expect(result.current.descentHistory).not.toContain(-80);
    expect(result.current.touchdownSpeed).not.toBe(80);
  });
});

const TOPICS = ["vessel.identity", "vessel.flight"];

/** A descent at 80 m/s, then a load as the mod sends one, back onto the same craft. */
function loadBack(delaySeconds: number) {
  const fixture = setupStreamFixture({
    suspendFrames: true,
    pinnedUt: 100,
    delaySeconds,
  });
  const { result } = renderHook(() => useLandingModel(), {
    wrapper: fixture.Provider,
  });
  act(() => {
    /* The craft was already flying when the save was made at 50. */
    fixture.emit("vessel.identity", IDENTITY, { validAt: 40 });
    fixture.emit("vessel.flight", { verticalSpeed: -10 }, { validAt: 40 });
    fixture.emit("vessel.flight", { verticalSpeed: -80 }, { validAt: 100 });
  });
  const before = [...result.current.descentHistory];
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
        keptThroughUt: 50,
        meta: makeMeta({ timelineEpoch: 1, validAt: 50 }),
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
    fixture.emit("vessel.identity", IDENTITY, {
      validAt: 50,
      timelineEpoch: 1,
    });
    fixture.emit(
      "vessel.flight",
      { verticalSpeed: -2 },
      { validAt: 50, timelineEpoch: 1 },
    );
    fixture.scrubTo(50);
  });
  return { before, after: result.current };
}

describe("a load back onto the same craft, as the mod sends one", () => {
  it("had the descent in its trend before the load", () => {
    expect(loadBack(30).before).toContain(-80);
  });

  it("starts the descent trend and the held touchdown speed over with no signal delay", () => {
    const { after } = loadBack(0);
    expect(after.descentHistory).not.toContain(-80);
    expect(after.touchdownSpeed).not.toBe(80);
  });

  it("starts the descent trend and the held touchdown speed over under a signal delay", () => {
    const { after } = loadBack(30);
    expect(after.descentHistory).not.toContain(-80);
    expect(after.touchdownSpeed).not.toBe(80);
  });
});
