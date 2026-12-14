import { Quality, Staleness } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { CommSignalComponent } from "./index";

const RECORDED_REPLAY = {
  staleness: Staleness.Recorded,
  quality: Quality.Loaded,
};

describe("CommNet while a blackout's recording is replayed over a live link", () => {
  let unmount: (() => void) | undefined;

  afterEach(() => {
    unmount?.();
    unmount = undefined;
  });

  it("does not say there is no signal", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    unmount = render(
      <fixture.Provider>
        <CommSignalComponent id="comms" w={6} h={8} />
      </fixture.Provider>,
    ).unmount;

    act(() => {
      fixture.emit("comms.link", { connected: true });
      fixture.emit("comms.signal", { strength: 0.87, modelled: false });
      fixture.emit(
        "vessel.comms",
        { connected: false, signalStrength: 0, controlState: 0 },
        RECORDED_REPLAY,
      );
    });

    await waitFor(() => expect(screen.getByText(/87/)).toBeTruthy());
    expect(screen.queryByText("No signal")).toBeNull();
    expect(screen.queryByText(/^None/)).toBeNull();
  });
});
