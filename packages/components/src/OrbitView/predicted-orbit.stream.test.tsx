import { DashboardItemContext } from "@ksp-gonogo/core";
import { Quality } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { describe, expect, it } from "vitest";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { OrbitViewComponent } from "./index";

/** An orbit a prediction made: its elements at one moment of a modelled flight, engines cold, above the air. */

const KERBIN = {
  index: 1,
  name: "Kerbin",
  gravParameter: 3.5316e12,
  radius: 600_000,
  atmosphere: { depth: 70_000, hasOxygen: true, seaLevelPressure: 101.3 },
};

/** 81.1 km by 76.0 km around Kerbin. */
const SHAPE = {
  referenceBodyIndex: 1,
  sma: 678_550,
  ecc: 0.003758,
  inc: 0.1,
  lan: 20.9,
  argPe: 244.7,
  mu: 3.5316e12,
};

function scene(orbit: Record<string, unknown>) {
  const fixture = setupStreamFixture({ pinnedUt: 1_350, suspendFrames: true });
  render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "predicted" }}>
        <OrbitViewComponent config={{}} id="predicted" w={9} h={18} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  act(() => {
    fixture.emit("trackingStation.bodies", { bodies: [KERBIN] });
    fixture.emit("vessel.identity", {
      vesselId: "editor",
      name: "PF2",
      vesselType: 0,
      situation: 3,
      parentBodyIndex: 1,
    });
    fixture.emit("vessel.propulsion", {
      totalMass: 4,
      dryMass: 2,
      currentThrust: 0,
    });
    // A predicted frame says nothing of how the game is simulating the craft, which reads as a craft under physics.
    fixture.emit("vessel.orbit", orbit, { quality: Quality.Loaded });
  });
}

describe("Orbit View over a predicted orbit", () => {
  it("shows the orbit's apsides when the frame says when its elements were taken", async () => {
    scene({
      ...SHAPE,
      meanAnomalyAtEpoch: 2.4,
      epoch: 1_350,
      timeToAp: 164,
      timeToPe: 1_088,
      patches: [],
      horizon: ANALYTIC_UNBOUNDED_HORIZON,
    });

    expect(screen.queryByText("CANNOT MODEL")).toBeNull();
    expect(visibleText()).toContain("81.1");
    expect(visibleText()).toContain("76.0");
    await act(async () => {});
  });

  it("has no apsides to show for the same shape with no time it was taken at", async () => {
    // The control: the shape alone places the craft nowhere on it.
    scene(SHAPE);

    expect(visibleText()).not.toContain("76.0");
    await act(async () => {});
  });
});
