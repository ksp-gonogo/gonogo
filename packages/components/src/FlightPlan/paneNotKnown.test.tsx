import { Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor, within } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { resetManualDoneCache } from "./manualStep";
import type { FlightPlan } from "./plan";
import { resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, loadSave, SAVE } from "./saveScene";
import { FlightPlanSection } from "./section";

const plan: FlightPlan = {
  id: "hop",
  name: "Hop",
  reserve: 0.1,
  steps: [
    { id: "up", kind: "launch", inputs: {} },
    { id: "hold", kind: "wait", inputs: { until: "phase angle" } },
    {
      id: "hand",
      kind: "manual",
      inputs: { label: "Deploy", duration: value("s", 30) },
    },
  ],
};

function emitCraft(
  fixture: ReturnType<typeof setupStreamFixture>,
  situation: Situation,
  launchUt: number | null,
) {
  loadSave(fixture.emit);
  fixture.emit("spaceCenter.scene", { scene: "Flight" });
  fixture.emit("vessel.identity", {
    vesselId: "v1",
    name: "Active Vessel",
    vesselType: 0,
    situation,
    parentBodyIndex: 1,
    launchUt,
  });
  fixture.emit("dv.summary", {
    stageCount: 3,
    totalDvVac: 4_000,
    totalDvAsl: 4_000,
    totalDvActual: 4_000,
  });
}

beforeEach(() => {
  localStorage.clear();
  resetPlanStoreCache();
  resetManualDoneCache();
});

describe("the Planning pane in flight", () => {
  it("reads Not known on the row of a step the flight cannot tell the end of", async () => {
    savePlan({ ...plan, save: SAVE });
    applyHere("v1", plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    render(
      <fixture.Provider>
        <ModalProvider>
          <FlightPlanSection />
        </ModalProvider>
      </fixture.Provider>,
    );
    act(() => emitCraft(fixture, Situation.PreLaunch, null));
    act(() => fixture.scrubTo(500));
    act(() => {
      fixture.emit("vessel.flight", { altitudeAsl: 20_000 });
      emitCraft(fixture, Situation.Flying, 0);
    });
    const row = await screen.findByRole("group", { name: /^Step 2: / });
    await waitFor(() =>
      expect(within(row).getByText("Not known")).toBeTruthy(),
    );
  });
});
