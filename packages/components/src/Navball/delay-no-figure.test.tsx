import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import { clearReckoners, registerReckoner } from "@ksp-gonogo/sitrep-client";
import { declareTestReckonable } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { fbwSide } from "../test/fbwSwitch";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { NavballComponent } from "./index";

afterEach(() => {
  clearActionHandlers();
  clearReckoners();
});

describe("Navball, where the delay model has no figure", () => {
  it("keeps the received delay on screen when the model states no route", async () => {
    declareTestReckonable("comms.delay", "navball-test", ["", "oneWaySeconds"]);
    registerReckoner("comms.delay", "navball-test", {
      deps: [],
      reckon: () => ({
        modelled: [
          { path: "", basis: "rate-integration" },
          { path: "oneWaySeconds", basis: "rate-integration" },
        ],
        reckon: () => ({ oneWaySeconds: null }),
      }),
    });
    const fixture = setupStreamFixture({
      delaySeconds: 30,
      suspendFrames: true,
    });
    render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "nav-no-route" }}>
          <NavballComponent
            config={{ controlMode: true }}
            id="nav-no-route"
            w={10}
            h={21}
          />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("comms.delay", { oneWaySeconds: 1.6 });
      fixture.emit("vessel.control", { throttle: 0.4 });
    });
    const arm = await fbwSide("ARMED");
    act(() => arm.click());
    act(() => {
      fixture.wall.advanceBy(5);
      fixture.emitFrame();
    });

    await waitFor(() =>
      expect(screen.getByText(/High signal delay/)).toBeInTheDocument(),
    );
    expect(document.body.textContent).toContain("FBW · 1s DELAY");
    expect(document.body.textContent).toContain("High signal delay (1s)");
  });
});
