import { useGameContext } from "@ksp-gonogo/core";
import {
  type LayerRun,
  type ModeLayer,
  modeFrames,
  setModeLayer,
} from "@ksp-gonogo/sitrep-client";
import { type ModeId, stillTrue } from "@ksp-gonogo/sitrep-sdk";
import {
  resetModeViewForTests,
  useTelemetry,
  useTelemetryOverlay,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  render,
  screen,
  setupStreamFixture,
  waitFor,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import orbitFrame from "./__fixtures__/orbit-frame.json";
import { ModeLayerProvider } from "./ModeLayerProvider";

const MODE = "test.runs" as ModeId;
const now = orbitFrame.meta.validAt;

function layer(runs: readonly LayerRun[]): ModeLayer {
  const made = modeFrames(MODE, [
    { topic: "vessel.orbit", validAt: now, payload: orbitFrame.payload },
  ]);
  if ("refused" in made) throw new Error(made.refused);
  return {
    mode: MODE,
    entry: 1,
    modelled: true,
    frames: made.frames,
    revision: 1,
    runs,
  };
}

const run = (sma: number): LayerRun => ({
  weight: 1,
  samples: [
    {
      topic: "vessel.orbit",
      validAt: now,
      payload: { ...orbitFrame.payload, sma },
    },
  ],
});

function Tile() {
  const orbit = stillTrue(useTelemetry("vessel.orbit"), undefined);
  return (
    <output aria-label="orbit">
      {orbit ? Math.round(Number(orbit.sma)) : "none"}
    </output>
  );
}

function Forming() {
  const overlay = useTelemetryOverlay();
  return (
    <output aria-label="forming">
      {overlay?.forming?.paths[0]?.places.length ?? "done"}
    </output>
  );
}

function Counted({ onRender }: { onRender: () => void }) {
  useTelemetryOverlay();
  onRender();
  return null;
}

describe("a mode's layer sent again with more runs and a longer forming path", () => {
  beforeEach(() => {
    setModeLayer(undefined);
    resetModeViewForTests();
  });

  it("changes what a reader of the overlay sees once, not once for the runs and again for the path", async () => {
    const fixture = setupStreamFixture({ pinnedUt: now + 60 });
    let renders = 0;
    render(
      <fixture.Provider>
        <ModeLayerProvider>
          <Counted onRender={() => renders++} />
          <Tile />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("mode.state", {
        mode: MODE,
        name: "Runs",
        answers: "craft",
        modelled: true,
        inputs: [],
        timeline: null,
        noTimeline: "",
        entry: 1,
      });
      setModeLayer(layer([run(700_000)]));
    });
    await waitFor(() =>
      expect(screen.getByLabelText("orbit").textContent).not.toBe("none"),
    );
    await act(async () => {});
    const place = { latitude: 1, longitude: 2 };
    const before = renders;
    await act(async () => {
      setModeLayer({
        ...layer([run(700_000), run(800_000)]),
        forming: {
          superseded: false,
          paths: [{ main: true, places: [place, place] }],
        },
      });
    });
    expect(renders - before).toBe(1);
  });
});

describe("a mode's layer sent again with runs that change no band", () => {
  beforeEach(() => {
    setModeLayer(undefined);
    resetModeViewForTests();
  });

  it("does not render a tile whose figure and bands are as they were", async () => {
    const fixture = setupStreamFixture({ pinnedUt: now + 60 });
    let renders = 0;
    function CountedTile() {
      renders++;
      useTelemetry("vessel.orbit");
      return null;
    }
    render(
      <fixture.Provider>
        <ModeLayerProvider>
          <CountedTile />
          <Tile />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("mode.state", {
        mode: MODE,
        name: "Runs",
        answers: "craft",
        modelled: true,
        inputs: [],
        timeline: null,
        noTimeline: "",
        entry: 1,
      });
      setModeLayer(layer([run(700_000), run(700_000)]));
    });
    await waitFor(() =>
      expect(screen.getByLabelText("orbit").textContent).not.toBe("none"),
    );
    await act(async () => {});
    const before = renders;
    await act(async () => {
      setModeLayer(layer([run(700_000), run(700_000), run(700_000)]));
    });
    expect(renders - before).toBe(0);
  });
});

describe("a mode's layer sent again with more runs", () => {
  beforeEach(() => {
    setModeLayer(undefined);
    resetModeViewForTests();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reaches the tiles without any of them being updated during a render", async () => {
    const errors = vi.spyOn(console, "error");
    const fixture = setupStreamFixture({ pinnedUt: now + 60 });
    render(
      <fixture.Provider>
        <ModeLayerProvider>
          <Tile />
          <Forming />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("mode.state", {
        mode: MODE,
        name: "Runs",
        answers: "craft",
        modelled: true,
        inputs: [],
        timeline: null,
        noTimeline: "",
        entry: 1,
      });
      setModeLayer(layer([run(700_000)]));
    });
    const sma = String(Math.round(Number(orbitFrame.payload.sma)));
    await waitFor(() =>
      expect(screen.getByLabelText("orbit").textContent).toBe(sma),
    );

    await act(async () => {
      setModeLayer(layer([run(700_000), run(800_000)]));
    });

    expect(screen.getByLabelText("orbit").textContent).toBe(sma);

    const place = { latitude: 1, longitude: 2 };
    await act(async () => {
      setModeLayer({
        ...layer([run(700_000)]),
        forming: {
          superseded: false,
          paths: [{ main: true, places: [place, place] }],
        },
      });
    });
    expect(screen.getByLabelText("forming").textContent).toBe("2");
    await act(async () => {
      setModeLayer(layer([run(700_000)]));
    });
    expect(screen.getByLabelText("forming").textContent).toBe("done");
    expect(
      errors.mock.calls.filter((call) =>
        String(call[0]).includes("Cannot update a component"),
      ),
    ).toEqual([]);
  });
});

describe("a mode's layer sent again with a longer forming path", () => {
  beforeEach(() => {
    setModeLayer(undefined);
    resetModeViewForTests();
  });

  it("does not render a widget gate, which reads only the game and the mode on screen", async () => {
    const fixture = setupStreamFixture({ pinnedUt: now + 60 });
    let renders = 0;
    function Gate() {
      renders++;
      useGameContext();
      return null;
    }
    render(
      <fixture.Provider>
        <ModeLayerProvider>
          <Gate />
          <Tile />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("mode.state", {
        mode: MODE,
        name: "Runs",
        answers: "craft",
        modelled: true,
        inputs: [],
        timeline: null,
        noTimeline: "",
        entry: 1,
      });
      setModeLayer(layer([run(700_000)]));
    });
    await waitFor(() =>
      expect(screen.getByLabelText("orbit").textContent).not.toBe("none"),
    );
    await act(async () => {});
    const before = renders;
    await act(async () => {
      setModeLayer({
        ...layer([run(700_000)]),
        forming: {
          superseded: false,
          paths: [{ main: true, places: [{ latitude: 1, longitude: 1 }] }],
        },
      });
    });
    expect(renders - before).toBe(0);
  });
});
