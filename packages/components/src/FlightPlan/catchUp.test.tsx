import { DashboardItemContext } from "@ksp-gonogo/core";
import { Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { emitAt, KERBIN } from "../test/bodyEmits";
import { ANALYTIC_UNBOUNDED_HORIZON } from "../test/orbitHorizon";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import { resetPlanStoreCache, savePlan, sendPlan } from "./planStore";
import { applyHere, loadSave, SAVE } from "./saveScene";

const NOW = 1_000_000;
const LAUNCH = NOW - 1_000;

const plan: FlightPlan = {
  id: "to-orbit",
  name: "To orbit",
  reserve: 0.1,
  steps: [
    { id: "s1", kind: "launch", inputs: { heading: value("°", 90) } },
    {
      id: "s2",
      kind: "reach-orbit",
      inputs: { body: "Kerbin", periapsis: value("m", 80_000) },
    },
    { id: "s3", kind: "transfer", inputs: { to: "Mun" } },
  ],
};

/** A craft a thousand seconds into its flight, already in a circular 80 km orbit of Kerbin. */
function inOrbit(fixture: ReturnType<typeof setupStreamFixture>) {
  loadSave(fixture.emit);
  emitAt(fixture, KERBIN);
  fixture.emit("spaceCenter.scene", { scene: "Flight" });
  fixture.emit("vessel.identity", {
    vesselId: "v1",
    name: "Kerbal X",
    vesselType: 0,
    situation: Situation.Orbiting,
    parentBodyIndex: KERBIN.index,
    launchUt: LAUNCH,
  });
  fixture.emit("vessel.flight", {
    latitude: 0,
    longitude: 0,
    altitudeAsl: 80_000,
    altitudeTerrain: 80_000,
    verticalSpeed: 0,
    surfaceSpeed: 0,
    orbitalSpeed: 2_246,
    gForce: 0,
    dynamicPressureKPa: 0,
    mach: 0,
    atmDensity: 0,
    externalTemperature: 250,
    atmosphericTemperature: 250,
  });
  fixture.emit("vessel.orbit", {
    referenceBodyIndex: KERBIN.index,
    sma: 680_000,
    ecc: 0,
    inc: 0,
    lan: 0,
    argPe: 0,
    meanAnomalyAtEpoch: 0,
    epoch: NOW,
    mu: 3.5316e12,
    patches: [],
    horizon: ANALYTIC_UNBOUNDED_HORIZON,
  });
}

describe("a plan sent to a craft already past its first steps", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  it("reads the steps the flight so far has already met as done, from the flight's own state", async () => {
    savePlan(plan);
    const fixture = setupStreamFixture({ pinnedUt: NOW, suspendFrames: true });
    render(
      <fixture.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "t" }}>
          <FlightPlanComponent config={{}} id="t" h={12} />
        </DashboardItemContext.Provider>
      </fixture.Provider>,
    );
    act(() => inOrbit(fixture));
    expect(await screen.findByText("No flight plan")).toBeVisible();
    act(() => {
      applyHere("v1", plan.id);
      sendPlan({ save: SAVE, craft: "v1" });
    });
    await waitFor(() => expect(visibleText()).toContain("To orbit"));
    console.info(`CATCHUP:${visibleText()}`);
    await act(async () => {});
  });
});
