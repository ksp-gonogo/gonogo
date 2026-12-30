import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  createFakeWallClock,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it, vi } from "vitest";
import { useDataSeries } from "./useDataSeries";

function Probe() {
  const range = useDataSeries("vessel.orbit.sma", 300);
  return <div data-testid="range">{range.v.join(",")}</div>;
}

function mount() {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: createFakeWallClock().now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);
  clock.scrubTo(100);
  render(
    <TelemetryProvider client={client} store={store}>
      <Probe />
    </TelemetryProvider>,
  );
  return { transport, store };
}

describe("useDataSeries across frames", () => {
  it("builds the window once while nothing it reads has moved, and again the frame a sample lands", () => {
    const { transport, store } = mount();
    act(() => {
      transport.emit("vessel.orbit", { sma: 679_400 }, { validAt: 10 });
      transport.emit("vessel.orbit", { sma: 679_800 }, { validAt: 50 });
      store.beginFrame();
    });
    expect(screen.getByTestId("range").textContent).toBe("679400,679800");

    const ranges = vi.spyOn(store, "sampleRange");
    act(() => {
      for (let frame = 0; frame < 30; frame++) store.beginFrame();
    });
    expect(ranges).not.toHaveBeenCalled();

    act(() => {
      transport.emit("vessel.orbit", { sma: 680_000 }, { validAt: 90 });
      store.beginFrame();
    });
    expect(ranges).toHaveBeenCalled();
    expect(screen.getByTestId("range").textContent).toBe(
      "679400,679800,680000",
    );
  });

  it("holds nothing of the game before once the game restarts, though the clock and the count of samples are the same", () => {
    const game = () => {
      const transport = new StubTransport();
      const client = new TelemetryClient(transport);
      const clock = new ViewClock({
        nowWall: createFakeWallClock().now,
        warpRate: () => 1,
        delaySeconds: () => 0,
      });
      const store = new TimelineStore(clock);
      clock.scrubTo(100);
      return { transport, client, store };
    };
    const tree = ({ client, store }: ReturnType<typeof game>) => (
      <TelemetryProvider client={client} store={store}>
        <Probe />
      </TelemetryProvider>
    );
    const report = (
      { transport, store }: ReturnType<typeof game>,
      sma: number,
    ) =>
      act(() => {
        transport.emit("vessel.orbit", { sma }, { validAt: 50 });
        store.beginFrame();
      });
    const before = game();
    const { rerender } = render(tree(before));
    report(before, 679_400);
    expect(screen.getByTestId("range").textContent).toBe("679400");

    const after = game();
    after.client.attachStore(after.store);
    after.client.subscribe("vessel.orbit", () => {});
    report(after, 900_000);
    while (after.store.dataRevision() < before.store.dataRevision())
      report(after, 900_000);
    expect(after.store.dataRevision()).toBe(before.store.dataRevision());
    rerender(tree(after));
    /* The new game's first frame updates the hook, and would otherwise land after the test body */
    act(() => {
      after.store.beginFrame();
    });
    const range = screen.getByTestId("range").textContent;
    expect(range).toMatch(/^900000(,900000)*$/);
    expect(range).not.toContain("679400");
  });
});
