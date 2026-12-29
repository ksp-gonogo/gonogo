import "./chargeRate";
import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import { act, render } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { PowerSystemsComponent } from "./index";

afterEach(() => clearActionHandlers());

const craftHolding = (amount: number) => ({
  parts: [
    {
      id: "1",
      name: "mk1pod",
      title: "Mk1 Command Pod",
      position: { x: 0, y: 0, z: 0 },
      bounds: { size: { x: 1, y: 1, z: 1 } },
      dryMass: 0.8,
      inverseStage: 0,
      maxTemp: 1200,
      category: "Pods",
      modules: [],
      isRobotics: false,
      isPowerRelated: false,
      resources: { ElectricCharge: { amount, maxAmount: 145 } },
      moduleStates: [],
    },
  ],
});

const START = 10_000;

/**
 * Draws a craft read once a real second while the game runs at `warp`, ten
 * frames to each reading, and gives whether the trend was drawn at each frame
 * from the third reading on.
 */
function trendDrawnAt(warp: number): boolean[] {
  const fixture = setupStreamFixture({ pinnedUt: START, suspendFrames: true });
  const { container, unmount } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "power-warp" }}>
        <PowerSystemsComponent id="power-warp" w={8} h={12} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  const drawn: boolean[] = [];
  for (let second = 0; second < 8; second++) {
    const readAt = START + second * warp;
    const meta = { validAt: readAt, deliveredAt: readAt };
    const amount = 140 - second;
    act(() => {
      fixture.emit("time.warp", { warpRate: warp, warpMode: 0 }, meta);
      fixture.emit("vessel.parts", craftHolding(amount), meta);
      fixture.emit(
        "vessel.resources",
        { resources: { ElectricCharge: { current: amount, max: 145 } } },
        meta,
      );
      fixture.scrubTo(readAt);
    });
    for (let frame = 0; frame < 10; frame++) {
      act(() => fixture.scrubTo(readAt + (frame / 10) * warp));
      if (second >= 2)
        drawn.push(
          container.querySelector('[aria-label*="level over the last"]') !==
            null,
        );
    }
  }
  unmount();
  return drawn;
}

describe("the charge trend under time warp", () => {
  it.each([
    1, 50, 100, 1000, 10_000,
  ])("stays on screen between readings at %i times warp", (warp) => {
    const drawn = trendDrawnAt(warp);
    expect(drawn).toHaveLength(60);
    expect(drawn.filter((there) => !there)).toEqual([]);
  });
});
