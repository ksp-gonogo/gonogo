import { defineUplinkClient } from "@ksp-gonogo/core";
import { Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { act, cleanup, render } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui-kit";
import { beforeEach, describe, expect, it } from "vitest";
import { drawnProps } from "../test/drawnProps";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { FlightPlan } from "./plan";
import {
  craftId,
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
  updatePlan,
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

function fly(applied: FlightPlan | null = plan) {
  if (applied) {
    savePlan(applied);
    applyHere("v1", applied.id);
  }
  const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
  const { container } = render(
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
  return { fixture, container };
}

describe("the plan of a craft launched from the editor", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
  });

  const identity = {
    vesselId: "v2",
    name: "MkI",
    vesselType: 0,
    situation: Situation.PreLaunch,
    parentBodyIndex: 1,
  };

  it("is carried though the editor's craft was withdrawn before the scene changed, and stays as it was at launch", async () => {
    const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
    render(
      <fixture.Provider>
        <FlightPlanUpkeep />
      </fixture.Provider>,
    );
    act(() => {
      loadSave(fixture.emit);
      savePlan(plan);
      applyHere(craftId("VAB", "MkI"), plan.id);
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      fixture.emit("editor.craft", { name: "MkI", facility: 1 } as never);
    });
    act(() => {
      fixture.emit("editor.craft", null as never);
    });
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Flight" });
      fixture.emit("vessel.identity", identity);
    });
    act(() => {
      updatePlan(plan.id, (p) => ({ ...p, steps: [] }));
    });

    const set = readFlightPlanSet();
    expect(set.applied["Apollo/v2"]).toBe(plan.id);
    expect(set.sent?.["Apollo/v2"]?.steps).toHaveLength(1);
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

  it("records a step on the frame its condition is met", async () => {
    const { fixture } = fly({
      ...plan,
      steps: [
        { id: "up", kind: "launch", inputs: {} },
        { id: "wait", kind: "wait", inputs: { duration: value("s", 5) } },
      ],
    });
    const waited = () => keptDone()?.wait;
    let last = 112;
    while (waited() === undefined && last < 130) {
      last += 1 / 16;
      act(() => fixture.scrubTo(last));
    }
    expect(waited()).toBe(117);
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

  it("is not drawn again on the frames only the time moves, with or without a plan", async () => {
    for (const applied of [null, plan]) {
      const { fixture, container } = fly(applied);
      const before = drawnProps(container, ModalProvider)[0];
      for (let i = 1; i <= 20; i++) act(() => fixture.scrubTo(112 + i / 16));
      expect(drawnProps(container, ModalProvider)[0]).toBe(before);
      cleanup();
    }
    await act(async () => {});
  });
});
