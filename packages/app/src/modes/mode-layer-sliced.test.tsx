import {
  type ModeLayer,
  modeFrames,
  setModeLayer,
} from "@ksp-gonogo/sitrep-client";
import { type ModeId, stillTrue } from "@ksp-gonogo/sitrep-sdk";
import {
  resetModeViewForTests,
  useTelemetry,
} from "@ksp-gonogo/sitrep-sdk/spine";
import {
  act,
  render,
  screen,
  setupStreamFixture,
  waitFor,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { beforeEach, describe, expect, it } from "vitest";
import orbitFrame from "./__fixtures__/orbit-frame.json";
import { ModeLayerProvider } from "./ModeLayerProvider";

const MODE = "test.sliced" as ModeId;
const now = orbitFrame.meta.validAt;

function layer(frames: number): ModeLayer {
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
    revision: 1,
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
});
