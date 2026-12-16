import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import {
  type ModeLayer,
  modeFrames,
  setModeLayer,
} from "@ksp-gonogo/sitrep-client";
import { type ModeId, stillTrue } from "@ksp-gonogo/sitrep-sdk";
import {
  resetModeViewForTests,
  TimelineStore,
  useTelemetry,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  render,
  screen,
  setupStreamFixture,
  waitFor,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import orbitFrame from "./__fixtures__/orbit-frame.json";
import { ModeLayerProvider } from "./ModeLayerProvider";

const MODE = "test.sliced" as ModeId;
const now = orbitFrame.meta.validAt;

setFlagsFromString("--expose-gc");
const exposedGc: unknown = runInNewContext("gc");
function gc(): void {
  if (typeof exposedGc !== "function") throw new Error("gc is not exposed");
  exposedGc();
}

function layer(frames: number, revision = 1): ModeLayer {
  const made = modeFrames(
    MODE,
    Array.from({ length: frames }, (_, i) => ({
      topic: "vessel.orbit",
      validAt: now + i,
      payload: orbitFrame.payload,
    })),
  );
  if ("refused" in made) throw new Error(made.refused);
  return {
    mode: MODE,
    entry: 1,
    modelled: true,
    frames: made.frames,
    revision,
  };
}

function Tile() {
  const orbit = stillTrue(useTelemetry("vessel.orbit"), undefined);
  return <output aria-label="orbit">{orbit ? "shown" : "none"}</output>;
}

describe("a mode's layer of many frames", () => {
  beforeEach(() => {
    setModeLayer(undefined);
    resetModeViewForTests();
  });

  it("is not built within the render that receives it, and is shown once it is built", async () => {
    const fixture = setupStreamFixture({ pinnedUt: now + 60 });
    render(
      <fixture.Provider>
        <ModeLayerProvider>
          <Tile />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    await act(async () => {
      fixture.emit("mode.state", {
        mode: MODE,
        name: "Sliced",
        answers: "craft",
        modelled: true,
        inputs: [],
        timeline: null,
        noTimeline: "",
        entry: 1,
      });
      setModeLayer(layer(3000));
    });
    expect(screen.getByLabelText("orbit").textContent).toBe("none");
    await waitFor(() =>
      expect(screen.getByLabelText("orbit").textContent).toBe("shown"),
    );
    await act(async () => {});
  });

  it("keeps no layer a later one has replaced", async () => {
    const fixture = setupStreamFixture({ pinnedUt: now + 60 });
    render(
      <fixture.Provider>
        <ModeLayerProvider>
          <Tile />
        </ModeLayerProvider>
      </fixture.Provider>,
    );
    await act(async () => {
      fixture.emit("mode.state", {
        mode: MODE,
        name: "Sliced",
        answers: "craft",
        modelled: true,
        inputs: [],
        timeline: null,
        noTimeline: "",
        entry: 1,
      });
    });
    /* A store lets a Topic nobody reads go a minute later, and is held by that timer until then, so those run at once here. */
    const idle: (() => void)[] = [];
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      ms?: number,
    ) => {
      if (ms !== undefined && ms >= 60_000) return idle.push(run);
      return realSetTimeout(run, ms);
    }) as typeof setTimeout);
    const shown: WeakRef<readonly string[]>[] = [];
    const show = async (revision: number) => {
      const built = vi.spyOn(TimelineStore.prototype, "beginFrame");
      await act(async () => {
        const next = layer(2100, revision);
        shown.push(new WeakRef(next.frames));
        setModeLayer(next);
      });
      await waitFor(() => expect(built).toHaveBeenCalled());
      built.mockRestore();
      await act(async () => {});
    };
    for (let revision = 1; revision <= 6; revision += 1) await show(revision);
    vi.mocked(globalThis.setTimeout).mockRestore();
    await act(async () => {
      for (const run of idle.splice(0)) run();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    gc();
    /* React may hold the render before the last one, so the newest two are not asked about. */
    expect(
      shown.slice(0, -2).filter((frames) => frames.deref() !== undefined),
    ).toHaveLength(0);
  });
});
