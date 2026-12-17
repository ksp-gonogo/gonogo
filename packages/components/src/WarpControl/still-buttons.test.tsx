import { DashboardItemContext } from "@ksp-gonogo/core";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { drawnProps } from "../test/drawnProps";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { WarpControlComponent } from "./index";
import { WarpButton } from "./styles";
import { WarpControlView } from "./WarpControlView";

const WARP = { warpRate: 1, warpRateIndex: 0, warpMode: 0, paused: false };

describe("WarpControl's buttons", () => {
  it("stay undrawn when a sample repeats the warp, and draw when the rung moves", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    const { container } = render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "warp-still" }}>
          <WarpControlComponent id="warp-still" w={6} h={9} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    act(() => fixture.emit("time.warp", WARP));
    await act(async () => {});
    const view = drawnProps(container, WarpControlView)[0];
    const before = drawnProps(container, WarpButton);

    // The widget itself renders, so it is the buttons that hold still.
    act(() => fixture.emit("time.warp", { ...WARP, warpRate: 1.5 }));
    expect(drawnProps(container, WarpControlView)[0]).not.toBe(view);
    drawnProps(container, WarpButton).forEach((props, i) => {
      expect(props).toBe(before[i]);
    });

    act(() => fixture.emit("time.warp", { ...WARP, warpRateIndex: 1 }));
    expect(
      screen.getByRole("button", { name: "5×", pressed: true }),
    ).toBeTruthy();
    const moved = drawnProps(container, WarpButton).filter(
      (props, i) => props !== before[i],
    );
    expect(moved.length).toBeGreaterThan(0);
    expect(moved.length).toBeLessThan(before.length);
  });
});
