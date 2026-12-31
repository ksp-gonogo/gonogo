import {
  DashboardItemContext,
  defineUplinkClient,
  PerfBudget,
} from "@ksp-gonogo/core";
import { Situation, value } from "@ksp-gonogo/sitrep-sdk";
import { act, render } from "@ksp-gonogo/test-utils";
import { ContributionsProvider } from "@ksp-gonogo/ui-kit";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { FlightPlanComponent } from "./index";
import type { FlightPlan } from "./plan";
import { resetPlanStoreCache, savePlan } from "./planStore";
import { applyHere, loadSave } from "./saveScene";

const PAD_UT = 50_000;
const plan: FlightPlan = {
  id: "hop",
  name: "Hop",
  reserve: 0.1,
  steps: [
    {
      id: "up",
      kind: "launch",
      inputs: { heading: value("°", 90), clearAltitude: value("m", 5_000) },
    },
    { id: "down", kind: "land", inputs: { on: "Kerbin" } },
  ],
};

beforeEach(() => {
  localStorage.clear();
  resetPlanStoreCache();
  for (const b of PerfBudget.getAll()) b.reset();
});

describe("a pinned step whose program is still running", () => {
  const uplink = defineUplinkClient({
    id: "run-test",
    version: "0.0.0-dev",
    name: "Run Test",
    description: "A test Uplink.",
  });
  uplink.registerContribution({
    id: "run-test-kind",
    contributes: "flight-plan.steps",
    compute: () => [
      {
        id: "run-test.boot",
        name: "Boot file",
        group: "Run test",
        pinned: true,
        inputs: {},
      },
    ],
  });
  uplink.registerContribution({
    id: "run-test-step",
    contributes: "flight-plan.pinned-steps",
    /* The stage number stands in for the program: 9 runs it, 8 or none cannot say, 7 has failed, 6 has failed with another still running, anything else has ended it. */
    deps: ["vessel.structure"],
    compute: ({ "vessel.structure": structure }) => {
      const stage =
        structure?.state === "observed"
          ? structure.value.currentStage
          : undefined;
      return [
        {
          id: "run-test.boot.1",
          kind: "run-test.boot",
          inputs: {},
          reason: "Remove it where it was set",
          running:
            stage === undefined || stage === 8
              ? null
              : stage === 9 || stage === 6,
          failed: stage === 7 || stage === 6,
        },
      ];
    },
  });

  function fly(h = 14) {
    savePlan(plan);
    applyHere("v1", plan.id);
    const stream = setupStreamFixture({
      pinnedUt: PAD_UT,
      suspendFrames: true,
    });
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: "hop" }}>
          <ContributionsProvider
            slots={["flight-plan.steps", "flight-plan.pinned-steps"]}
          >
            <FlightPlanComponent config={{}} id="hop" h={h} />
          </ContributionsProvider>
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    act(() => {
      loadSave(stream.emit);
      stream.emit("spaceCenter.scene", { scene: "Flight" });
      stream.emit("trackingStation.bodies", {
        bodies: [{ name: "Kerbin", index: 1, radius: 600_000 }],
      });
    });
    return (altitude: number, stage: number, situation = Situation.Flying) =>
      act(() => {
        stream.emit("vessel.flight", { altitudeAsl: altitude });
        stream.emit("vessel.structure", { currentStage: stage });
        stream.emit("vessel.identity", {
          vesselId: "v1",
          name: "Hopper",
          vesselType: 0,
          situation,
          parentBodyIndex: 1,
          launchUt: situation === Situation.PreLaunch ? undefined : PAD_UT - 20,
        });
      });
  }

  const NAMES = ["Boot file", "Launch", "Land"];
  /** The largest element round a step's name that names no other step: its card. */
  const card = (name: string) => {
    const holds = (el: Element, other: string) =>
      el.textContent?.includes(other) === true;
    let found = [...document.querySelectorAll("span, button")].find(
      (el) => el.textContent === name,
    ) as Element;
    while (
      found.parentElement &&
      !NAMES.some((n) => n !== name && holds(found.parentElement!, n))
    ) {
      found = found.parentElement;
    }
    return found;
  };
  const marked = (name: string) =>
    card(name).querySelector("[data-current]") !== null ||
    card(name).matches("[data-current]");

  it("is shown as being flown, not done, while the steps after it are still judged", () => {
    const to = fly();
    to(1_000, 9);
    expect(marked("Boot file")).toBe(true);
    expect(card("Boot file").textContent).not.toContain("Done");
    to(5_200, 9);
    expect(card("Launch").textContent).toContain("Done");
    expect(marked("Land")).toBe(true);
    expect(marked("Boot file")).toBe(true);
    expect(card("Boot file").textContent).not.toContain("Done");
  });

  it("is done once the program ends", () => {
    const to = fly();
    to(1_000, 9);
    to(1_100, 1);
    expect(card("Boot file").textContent).toContain("Done");
    expect(marked("Boot file")).toBe(false);
  });

  it("reads not known, never done, while whether it runs cannot be told", () => {
    const to = fly();
    to(1_000, 8);
    expect(card("Boot file").textContent).not.toContain("Done");
    expect(visibleText()).toContain("Not known");
  });

  it.each([
    ["ended", 7],
    ["ended while another still runs", 6],
  ])("is failed, never done, when its program %s on an error", (_, stage) => {
    const to = fly();
    to(1_000, 9);
    to(1_100, stage);
    expect(card("Boot file").textContent).toContain("Failed");
    expect(card("Boot file").textContent).not.toContain("Done");
    to(5_200, stage);
    expect(card("Boot file").textContent).toContain("Failed");
    expect(card("Launch").textContent).toContain("Done");
    expect(marked("Land")).toBe(true);
  });

  it("is said by the plan's badge to have failed, not to be expected to", () => {
    const to = fly();
    to(1_000, 7);
    expect(visibleText()).toContain("Failed at step 1");
    expect(visibleText()).not.toContain("Exp. fail");
  });

  it("is said to have failed while the craft still stands on the pad", () => {
    const to = fly();
    to(70, 9, Situation.PreLaunch);
    expect(visibleText()).not.toContain("Failed at step");
    to(70, 7, Situation.PreLaunch);
    expect(visibleText()).toContain("Failed at step 1");
    expect(visibleText()).not.toContain("On plan");
    expect(card("Boot file").textContent).toContain("Failed");
    to(70, 9, Situation.PreLaunch);
    expect(visibleText()).not.toContain("Failed at step");
  });

  it("is flown again, and done, when a failed program is run again and ends", () => {
    const to = fly();
    to(1_000, 7);
    expect(card("Boot file").textContent).toContain("Failed");
    to(1_100, 9);
    expect(visibleText()).not.toContain("Failed at step");
    expect(marked("Boot file")).toBe(true);
    expect(card("Boot file").textContent).not.toContain("Failed");
    to(1_200, 1);
    expect(card("Boot file").textContent).toContain("Done");
  });

  it("is not said to be short of Δv in the small form when its program failed", () => {
    const to = fly(5);
    to(1_000, 7);
    expect(visibleText()).toContain("Δv margin");
    expect(visibleText()).not.toContain("Short from");
  });
});
