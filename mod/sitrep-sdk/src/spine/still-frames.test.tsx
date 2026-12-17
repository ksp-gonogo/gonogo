// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render } from "../testing";
import { StubTransport } from "../testing/stub-transport";
import { TelemetryClient } from "./client";
import { sampleActiveReading, TelemetryProvider } from "./context";
import { TimelineStore } from "./timeline-store";
import { ViewClock } from "./view-clock";

/* The wall clock and the tick are both in the test's hands, so every frame counted is one the provider chose to mint. */
function setUp(delaySeconds = 0) {
  let wall = 100;
  const clock = new ViewClock({
    nowWall: () => wall,
    delaySeconds: () => delaySeconds,
  });
  clock.suspendFrames();
  const store = new TimelineStore(clock);
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  render(
    <TelemetryProvider client={client} store={store}>
      {null}
    </TelemetryProvider>,
  );
  const minted = vi.fn();
  store.subscribeFrame(minted);
  const tick = (seconds: number) =>
    act(() => {
      wall += seconds;
      clock.emitFrame();
    });
  clock.observeSample(1000, 1000, 0);
  tick(0.5);
  minted.mockClear();
  return { minted, tick, clock, store, client, transport };
}

describe("frames while nothing moves", () => {
  beforeEach(() => {
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      cb(0);
      return 0;
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("mints none for a tick that moves neither the view time nor the data", () => {
    const { minted, tick } = setUp();
    for (let i = 0; i < 5; i++) tick(0.008);
    expect(minted).not.toHaveBeenCalled();
  });

  it("still mints about ten times a second, for what turns on real time alone", () => {
    const { minted, tick } = setUp();
    for (let i = 0; i < 125; i++) tick(0.008);
    expect(minted.mock.calls.length).toBeGreaterThanOrEqual(8);
    expect(minted.mock.calls.length).toBeLessThanOrEqual(11);
  });

  it("mints on the next tick once the view time moves", () => {
    const { minted, tick, clock } = setUp();
    clock.observeSample(1000.5, 1000.5, 0);
    tick(0.008);
    expect(minted).toHaveBeenCalledTimes(1);
  });

  it("mints on the next tick when the link drops and when it returns, with the clock and the data still", () => {
    const { minted, tick, store } = setUp();
    act(() => store.setTransportConnected(false));
    tick(0.016);
    expect(minted).toHaveBeenCalledTimes(1);
    act(() => store.setTransportConnected(true));
    tick(0.016);
    expect(minted).toHaveBeenCalledTimes(2);
  });

  it("answers a caller about to act with the reading as it stands, not as the last frame judged it", () => {
    const { minted, store, clock, client, transport } = setUp();
    client.subscribe("vessel.control", () => {});
    store.declareKeyframeInterval("vessel.control", 1);
    act(() => {
      transport.emit("vessel.control", { gear: false }, { validAt: 1000 });
    });
    minted.mockClear();
    expect(sampleActiveReading("vessel.control").state).toBe("observed");

    clock.observeSample(1600, 1600, 0);
    expect(sampleActiveReading("vessel.control").state).toBe("held");
    expect(minted).not.toHaveBeenCalled();
  });

  it("mints on every tick while a signal delay carries the craft's present ahead", () => {
    const { minted, tick } = setUp(5);
    for (let i = 0; i < 5; i++) tick(0.008);
    expect(minted).toHaveBeenCalledTimes(5);
  });
});
