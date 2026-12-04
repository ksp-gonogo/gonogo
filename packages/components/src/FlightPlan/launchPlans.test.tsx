import { Situation } from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen } from "@ksp-gonogo/test-utils";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import type { FlightPlan } from "./plan";
import {
  applyPlan,
  craftId,
  planLaunch,
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
} from "./planStore";
import { loadSave, SAVE } from "./saveScene";
import { FlightPlanUpkeep } from "./upkeep";

const plan = (id: string, name = id): FlightPlan => ({
  id,
  name,
  reserve: 0.1,
  steps: [{ id: "up", kind: "launch", inputs: {} }],
});

const VAB = 1;
const SPH = 2;
const HOPPER = craftId("VAB", "Hopper");
const applied = () => readFlightPlanSet().applied;

function stage() {
  const fixture = setupStreamFixture({ pinnedUt: 112, suspendFrames: true });
  render(
    <fixture.Provider>
      <FlightPlanUpkeep />
    </fixture.Provider>,
  );
  act(() => loadSave(fixture.emit));
  const scene = (name: string) =>
    act(() => fixture.emit("spaceCenter.scene", { scene: name }));
  const editor = (name: string, facility = VAB) =>
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Editor" });
      fixture.emit("editor.craft", {
        revision: 1,
        facility,
        name,
        mass: 10,
        dryMass: 8,
        centreOfMass: null,
        dvReady: true,
        dvBody: "Kerbin",
        dvAltitude: 0,
        stages: [],
        deltaV: null,
        actionGroups: [],
        customGroups: [],
      });
    });
  const vessel = (vesselId: string, name: string, flightId?: string) =>
    act(() => {
      fixture.emit("spaceCenter.scene", { scene: "Flight" });
      fixture.emit("vessel.identity", {
        vesselId,
        ...(flightId === undefined ? {} : { flightId }),
        name,
        vesselType: 0,
        situation: Situation.PreLaunch,
        parentBodyIndex: 1,
      });
    });
  const listed = (ships: [string, number][]) =>
    act(() =>
      fixture.emit(
        "spaceCenter.savedShips",
        ships.map(([name, facilityOrdinal]) => ({
          name,
          partCount: 1,
          totalMass: 1,
          facility: facilityOrdinal === VAB ? "VAB" : "SPH",
          facilityOrdinal,
          requiresFunds: 0,
          missingParts: [],
        })),
      ),
    );
  return { scene, editor, vessel, listed };
}

describe("a plan follows its craft to every launch", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
    savePlan(plan("p", "Hop plan"));
  });

  it("goes with a launch from the editor, which the game's own Launch button makes", async () => {
    const world = stage();
    world.editor("Hopper");
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    world.vessel("v1", "Hopper");
    expect(applied()[`${SAVE}/v1`]).toBe("p");
    await act(async () => {});
  });

  it("goes with a launch of the saved craft sent from Launch & Recovery, with nothing open in the editor", async () => {
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    const world = stage();
    world.scene("SpaceCenter");
    act(() => planLaunch({ save: SAVE, craft: HOPPER }));
    world.vessel("v1", "Hopper");
    expect(applied()[`${SAVE}/v1`]).toBe("p");
    await act(async () => {});
  });

  it("goes with every launch of the craft, with no editor visit between", async () => {
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    const world = stage();
    act(() => planLaunch({ save: SAVE, craft: HOPPER }));
    world.vessel("v1", "Hopper");
    act(() => planLaunch({ save: SAVE, craft: HOPPER }));
    world.vessel("v2", "Hopper");
    expect(applied()[`${SAVE}/v1`]).toBe("p");
    expect(applied()[`${SAVE}/v2`]).toBe("p");
    await act(async () => {});
  });

  it("goes with every launch from the game's own button too", async () => {
    const world = stage();
    world.editor("Hopper");
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    world.vessel("v1", "Hopper");
    world.vessel("v2", "Hopper");
    expect(applied()[`${SAVE}/v1`]).toBe("p");
    expect(applied()[`${SAVE}/v2`]).toBe("p");
    await act(async () => {});
  });

  it("is kept by the vessel when the flight is reverted to launch", async () => {
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    const world = stage();
    act(() => planLaunch({ save: SAVE, craft: HOPPER }));
    world.vessel("v1", "Hopper");
    world.scene("SpaceCenter");
    world.vessel("v1", "Hopper");
    expect(applied()[`${SAVE}/v1`]).toBe("p");
    expect(Object.keys(applied()).filter((k) => k.includes("/v"))).toEqual([
      `${SAVE}/v1`,
    ]);
    await act(async () => {});
  });

  it("is kept by the vessel when only its flight id changes on a revert to launch", async () => {
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    const world = stage();
    act(() => planLaunch({ save: SAVE, craft: HOPPER }));
    world.vessel("v1", "Hopper", "flight-1");
    world.scene("SpaceCenter");
    world.vessel("v1", "Hopper", "flight-2");
    expect(applied()[`${SAVE}/v1`]).toBe("p");
    expect(Object.keys(applied()).filter((k) => k.includes("/v"))).toEqual([
      `${SAVE}/v1`,
    ]);
    await act(async () => {});
  });

  it("is still the craft's after a revert to the editor, so a relaunch takes it", async () => {
    const world = stage();
    world.editor("Hopper");
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    world.vessel("v1", "Hopper");
    world.editor("Hopper");
    expect(applied()[`${SAVE}/${HOPPER}`]).toBe("p");
    world.vessel("v2", "Hopper");
    expect(applied()[`${SAVE}/v2`]).toBe("p");
    await act(async () => {});
  });

  it("is not taken by a craft that never had one, whatever the editor holds", async () => {
    const world = stage();
    world.editor("Hopper");
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    act(() => planLaunch({ save: SAVE, craft: craftId("VAB", "Lander") }));
    world.vessel("v1", "Lander");
    expect(applied()[`${SAVE}/v1`]).toBeUndefined();
    await act(async () => {});
  });

  it("is not taken by the same name in the other facility", async () => {
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    const world = stage();
    act(() => planLaunch({ save: SAVE, craft: craftId("SPH", "Hopper") }));
    world.vessel("v1", "Hopper");
    expect(applied()[`${SAVE}/v1`]).toBeUndefined();
    await act(async () => {});
  });

  it("is launched with once another craft's plan is chosen for it, and recorded against that craft", async () => {
    const lander = craftId("VAB", "Lander");
    const world = stage();
    world.editor("Hopper");
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    act(() => planLaunch({ save: SAVE, craft: lander, planId: "p" }));
    world.vessel("v1", "Lander");
    expect(applied()[`${SAVE}/v1`]).toBe("p");
    expect(applied()[`${SAVE}/${lander}`]).toBe("p");
    await act(async () => {});
  });

  it("is edited by a station before the main screen launches, and the vessel flies the edit", async () => {
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    const world = stage();
    act(() => savePlan({ ...plan("p", "Hop plan"), reserve: 0.4 }));
    act(() => planLaunch({ save: SAVE, craft: HOPPER }));
    world.vessel("v1", "Hopper");
    const flown = readFlightPlanSet().plans.find(
      (p) => p.id === applied()[`${SAVE}/v1`],
    );
    expect(flown?.reserve).toBe(0.4);
    await act(async () => {});
  });
});

describe("the craft in the editor", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
    savePlan(plan("p", "Hop plan"));
  });

  it("keeps its plan while another craft is loaded and has it back when it is loaded again", async () => {
    const world = stage();
    world.editor("Hopper");
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    world.editor("Lander");
    expect(applied()[`${SAVE}/${craftId("VAB", "Lander")}`]).toBeUndefined();
    world.editor("Hopper");
    expect(applied()[`${SAVE}/${HOPPER}`]).toBe("p");
    await act(async () => {});
  });

  it("is a different craft in the SPH from one of the same name in the VAB", async () => {
    const world = stage();
    world.editor("Hopper", VAB);
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    world.editor("Hopper", SPH);
    world.vessel("v1", "Hopper");
    expect(applied()[`${SAVE}/v1`]).toBeUndefined();
    await act(async () => {});
  });
});

describe("a craft saved under a new name", () => {
  beforeEach(() => {
    localStorage.clear();
    resetPlanStoreCache();
    savePlan(plan("p", "Hop plan"));
  });

  async function saveAs() {
    const world = stage();
    world.listed([["Hopper", VAB]]);
    world.editor("Hopper");
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    world.editor("Hopper Two");
    expect(screen.queryByRole("button", { name: /Give .* a copy/ })).toBeNull();
    world.listed([
      ["Hopper", VAB],
      ["Hopper Two", VAB],
    ]);
    await screen.findByText(/Hopper was saved as Hopper Two/);
  }

  const two = () => applied()[`${SAVE}/${craftId("VAB", "Hopper Two")}`];

  it("asks the operator once the save shows, and starts the new craft with no plan on request", async () => {
    await saveAs();
    await userEvent.click(
      screen.getByRole("button", { name: "Start Hopper Two with no plan" }),
    );
    expect(two()).toBeUndefined();
    expect(applied()[`${SAVE}/${HOPPER}`]).toBe("p");
    await act(async () => {});
  });

  it("shares the plan between both crafts on request", async () => {
    await saveAs();
    await userEvent.click(
      screen.getByRole("button", { name: "Use Hop plan for both craft" }),
    );
    expect(two()).toBe("p");
    expect(applied()[`${SAVE}/${HOPPER}`]).toBe("p");
    await act(async () => {});
  });

  it("gives the new craft its own copy on request", async () => {
    await saveAs();
    await userEvent.click(
      screen.getByRole("button", {
        name: "Give Hopper Two a copy of Hop plan",
      }),
    );
    const copy = two();
    expect(copy).toBeDefined();
    expect(copy).not.toBe("p");
    expect(applied()[`${SAVE}/${HOPPER}`]).toBe("p");
    expect(readFlightPlanSet().plans.map((p) => p.id)).toContain(copy);
    await act(async () => {});
  });

  it("asks at the launch when the craft is launched under the new name before it is saved", async () => {
    const world = stage();
    world.listed([["Hopper", VAB]]);
    world.editor("Hopper");
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    world.editor("Hopper Two");
    expect(screen.queryByText(/was saved as/)).toBeNull();
    world.vessel("v1", "Hopper Two");
    await screen.findByText(/Hopper was saved as Hopper Two/);
    await userEvent.click(
      screen.getByRole("button", { name: "Use Hop plan for both craft" }),
    );
    expect(two()).toBe("p");
    await act(async () => {});
  });

  it("is not asked about when an existing craft is loaded in its place", async () => {
    const world = stage();
    world.listed([
      ["Hopper", VAB],
      ["Lander", VAB],
    ]);
    world.editor("Hopper");
    act(() => applyPlan({ save: SAVE, craft: HOPPER }, "p"));
    world.editor("Lander");
    await act(async () => {});
    expect(screen.queryByText(/was saved as/)).toBeNull();
  });
});
