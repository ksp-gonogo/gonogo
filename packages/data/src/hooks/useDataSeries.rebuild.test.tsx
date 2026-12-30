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
import type { SeriesRange } from "../types";
import {
  type SeriesWindowOptions,
  useDataSeries,
  useSeriesWindow,
} from "./useDataSeries";

function Probe() {
  const range = useDataSeries("vessel.orbit.sma", 300);
  return (
    <div data-testid="range" data-end={range.windowEndAt}>
      {range.v.join(",")}
    </div>
  );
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
  return { transport, client, store, clock };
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

  describe("as the view time moves on", () => {
    const shown = () => screen.getByTestId("range").textContent;
    const FRAME = 1 / 60;

    /** Three samples in a 300 s window that closes at 100.2, and a fourth stored ahead of the view time. */
    function flown() {
      const { transport, store, clock } = mount();
      /** One store frame for each animation tick from the view time now up to `ut`. */
      const playTo = (ut: number) =>
        act(() => {
          for (let at = clock.viewUt() + FRAME; at < ut; at += FRAME) {
            clock.scrubTo(at);
            store.beginFrame();
          }
          clock.scrubTo(ut);
          store.beginFrame();
        });
      act(() => {
        for (const [validAt, sma] of [
          [10, 1],
          [50, 2],
          [90, 3],
          [100.6, 4],
        ]) {
          transport.emit("vessel.orbit", { sma }, { validAt });
        }
        clock.scrubTo(100.2);
        store.beginFrame();
      });
      return { transport, store, clock, playTo };
    }

    it("builds nothing on the frames that carry no sample to an edge of the window", () => {
      const { store, playTo } = flown();
      expect(shown()).toBe("1,2,3");
      const ranges = vi.spyOn(store, "sampleRange");
      playTo(100.55);
      expect(ranges).not.toHaveBeenCalled();
      expect(shown()).toBe("1,2,3");
    });

    it("shows a sample stored ahead of the view time on the frame the view time reaches it", () => {
      const { playTo } = flown();
      playTo(100.599);
      expect(shown()).toBe("1,2,3");
      playTo(100.6);
      expect(shown()).toBe("1,2,3,4");
    });

    it("drops the oldest sample on the frame the window's start passes it", () => {
      const { clock, store, playTo } = flown();
      act(() => {
        clock.scrubTo(309.7);
        store.beginFrame();
      });
      playTo(310);
      expect(shown()).toBe("1,2,3,4");
      playTo(310.01);
      expect(shown()).toBe("2,3,4");
    });

    it("carries a value that holds on to each whole second as it comes", () => {
      const { clock, store, playTo } = flown();
      act(() => {
        clock.scrubTo(200.5);
        store.beginFrame();
      });
      const end = () => screen.getByTestId("range").getAttribute("data-end");
      expect(end()).toBe("200");
      playTo(200.99);
      expect(end()).toBe("200");
      playTo(201);
      expect(end()).toBe("201");
    });

    it("goes back with a view time moved back", () => {
      const { clock, store, playTo } = flown();
      playTo(100.7);
      expect(shown()).toBe("1,2,3,4");
      act(() => {
        clock.scrubTo(60);
        store.beginFrame();
      });
      expect(shown()).toBe("1,2");
    });
  });

  it.each<[string, SeriesWindowOptions]>([
    ["cut at the window's start", {}],
    ["led in", { leadIn: true }],
    ["led in and never empty", { leadIn: true, keepLatest: true }],
  ])("shows on every frame what a chart opened on that frame would show, %s", (_name, options) => {
    const { transport, client, store, clock } = mount();
    const windowSec = 6;
    let kept: SeriesRange | undefined;
    let fresh: SeriesRange | undefined;
    function Read({ into }: { into: (range: SeriesRange) => void }) {
      into(useSeriesWindow("vessel.orbit.sma", windowSec, undefined, options));
      return null;
    }
    const tree = (key: number) => (
      <TelemetryProvider client={client} store={store}>
        <Read
          into={(range) => {
            kept = range;
          }}
        />
        <Read
          key={key}
          into={(range) => {
            fresh = range;
          }}
        />
      </TelemetryProvider>
    );
    const { rerender } = render(tree(0));
    let seed = 7;
    const chance = () => {
      seed = (seed * 16_807) % 2_147_483_647;
      return seed / 2_147_483_647;
    };
    let sentTo = 100;
    for (let frame = 1; frame <= 600; frame++) {
      const viewUt = 100 + frame * 0.05;
      act(() => {
        /* Samples come in bunches, up to 3 s ahead of the view time, with silences longer than the window. */
        while (sentTo < viewUt + 1 && chance() < 0.3) {
          sentTo += chance() < 0.1 ? 9 : chance() * 2;
          transport.emit(
            "vessel.orbit",
            { sma: Math.round(chance() * 3) },
            { validAt: sentTo },
          );
        }
        clock.scrubTo(viewUt);
        store.beginFrame();
      });
      rerender(tree(frame));
      expect(kept, `at ${viewUt}`).toEqual(fresh);
    }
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
