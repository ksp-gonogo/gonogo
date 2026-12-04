import { defineUplinkClient } from "@ksp-gonogo/core";
import { Situation } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { FlightPlan } from "./plan";
import {
  applyPlan,
  EDITOR,
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
} from "./planStore";
import { applyHere, loadSave } from "./saveScene";
import { FlightPlanUpkeep } from "./upkeep";

const plan: FlightPlan = {
  id: "p",
  name: "P",
  reserve: 0.1,
  steps: [{ id: "up", kind: "launch", inputs: {} }],
};

const keptDone = () =>
  JSON.parse(localStorage.getItem("gonogo.flightPlans.latch") ?? "{}")[
    "Apollo/v1/p"
  ]?.doneAt;

function fly() {
  savePlan(plan);
  applyHere("v1", plan.id);
  const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
  render(
    <fixture.Provider>
      <FlightPlanUpkeep />
    </fixture.Provider>,
  );
  act(() => {
    loadSave(fixture.emit);
    fixture.emit("spaceCenter.scene", { scene: "Flight" });
    fixture.emit("vessel.flight", { altitudeAsl: 20_000 });
    fixture.emit("vessel.identity", {
      vesselId: "v1",
      name: "Active Vessel",
      vesselType: 0,
      situation: Situation.Flying,
      parentBodyIndex: 1,
      launchUt: 0,
    });
  });
}

describe("the craft launched from the editor", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  it.each([
    ["Pad Trial", "p"],
    ["Pad Trial Two", undefined],
  ])("named %s has the plan applied to Pad Trial only if that is its name", async (name, applied) => {
    savePlan(plan);
    applyPlan({ save: "Apollo", craft: EDITOR, name: "Pad Trial" }, plan.id);
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    render(
      <fixture.Provider>
        <FlightPlanUpkeep />
      </fixture.Provider>,
    );
    act(() => {
      loadSave(fixture.emit);
      fixture.emit("spaceCenter.scene", { scene: "Flight" });
      fixture.emit("vessel.identity", {
        vesselId: "v1",
        name,
        vesselType: 0,
        situation: Situation.PreLaunch,
        parentBodyIndex: 1,
      });
    });
    expect(readFlightPlanSet().applied["Apollo/v1"]).toBe(applied);
    await act(async () => {});
  });
});

describe("the plan's latch on the screen that holds the plans", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  it("is kept with no Flight Plan open, so a joined screen has the main screen's Done times to show", async () => {
    fly();
    expect(keptDone()).toEqual({ up: 112 });
    await act(async () => {});
  });

  it("judges the plan with the steps pinned to its head, as the Flight Plan shows it", async () => {
    defineUplinkClient({
      id: "pin-latch",
      version: "0.0.0-dev",
      name: "Pin Latch",
      description: "A test Uplink.",
    }).registerContribution({
      id: "pin-latch-step",
      contributes: "flight-plan.pinned-steps",
      compute: () => [
        {
          id: "pin-latch.check",
          kind: "manual",
          inputs: { label: "Check the boot files" },
          reason: "Remove it where it was set",
        },
      ],
    });
    fly();
    /* The pinned manual step is not marked done, so the launch after it is not reached yet. */
    expect(keptDone() ?? {}).toEqual({});
    await act(async () => {});
  });
});
