import { act, render } from "@ksp-gonogo/test-utils";
import { describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { useLastKnownTrajectory } from "./useLastKnownTrajectory";

describe("useLastKnownTrajectory", () => {
  it("renders its caller when the next ask is due, not on every frame", () => {
    const fixture = setupStreamFixture({ suspendFrames: true });
    let renders = 0;
    function Probe() {
      renders += 1;
      useLastKnownTrajectory(undefined, null, { inOrbitPlane: true });
      return null;
    }
    render(
      <fixture.Provider>
        <Probe />
      </fixture.Provider>,
    );
    fixture.client.subscribe("vessel.orbit", () => undefined);
    act(() =>
      fixture.emit("vessel.orbit", {}, { validAt: 1000, deliveredAt: 1000 }),
    );
    const settled = renders;
    const from = fixture.store.clock.utNowEstimate();

    for (let i = 0; i < 5; i += 1) {
      fixture.wall.advanceBy(0.1);
      act(() => fixture.emitFrame());
    }
    expect(fixture.store.clock.utNowEstimate()).toBeGreaterThan(from);
    expect(renders).toBe(settled);

    fixture.wall.advanceBy(31);
    act(() => fixture.emitFrame());
    expect(renders).toBeGreaterThan(settled);
  });
});
