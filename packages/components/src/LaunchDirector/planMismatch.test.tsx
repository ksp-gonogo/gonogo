import { DashboardItemContext } from "@ksp-gonogo/core";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyPlan,
  craftId,
  noteEditorCraft,
  readFlightPlanSet,
  resetPlanStoreCache,
  savePlan,
} from "../FlightPlan/planStore";
import { loadSave, SAVE } from "../FlightPlan/saveScene";
import {
  type MockDataSourceFixture,
  setupMockDataSource,
  teardownMockDataSource,
} from "../test/setupMockDataSource";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { LaunchDirectorComponent } from "./index";

/**
 * Each action presses the on-screen control it names, so every case here
 * asserts what a click on that control is already asserted to do in
 * `index.test.tsx`: arm on the first press, dispatch on the second, and do
 * nothing where the control is dark or not drawn.
 */

const ID = "ld";
const SHIP = "Mun Hopper";

describe("launching a craft the open plan was not made for", () => {
  let cmdFixture: MockDataSourceFixture;
  let stream: ReturnType<typeof setupStreamFixture>;

  beforeEach(async () => {
    localStorage.clear();
    resetPlanStoreCache();
    cmdFixture = await setupMockDataSource({ keys: [] });
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  });

  afterEach(() => {
    teardownMockDataSource(cmdFixture);
  });

  const sent = () =>
    stream.transport.sentCommands.filter((c) => c.command === "ksp.launch");
  const applied = () => readFlightPlanSet().applied;
  const mine = `${SAVE}/${craftId("VAB", SHIP)}`;

  async function pad(openFor?: string) {
    savePlan({ id: "p", name: "Lander plan", reserve: 0.1, steps: [] });
    render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: ID }}>
          <LaunchDirectorComponent id={ID} h={18} />
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
    act(() => {
      stream.emit("career.status", {
        balances: { funds: 100_000, reputation: 0, science: 0 },
        facilities: null,
        contracts: null,
        strategies: null,
        tech: null,
      });
      stream.emit("spaceCenter.scene", {
        scene: "SpaceCenter",
        launchSite: "LaunchPad",
      });
      stream.emit("spaceCenter.launchSites", [
        {
          name: "LaunchPad",
          displayName: "KSC Pad",
          editorFacility: "VAB",
          bodyIndex: 1,
          isStock: true,
          padOccupied: null,
          padVesselTitle: null,
        },
      ]);
      stream.emit("spaceCenter.savedShips", [
        {
          name: SHIP,
          partCount: 12,
          totalMass: 5.5,
          facility: "VAB",
          facilityOrdinal: 1,
          requiresFunds: 8000,
          missingParts: [],
        },
      ]);
      stream.emit("spaceCenter.crewRoster", []);
    });
    if (openFor !== undefined) {
      act(() => {
        applyPlan({ save: SAVE, craft: openFor }, "p");
        noteEditorCraft(SAVE, openFor);
      });
    }
    await userEvent.click(await screen.findByText(new RegExp(SHIP)));
    act(() => loadSave(stream.emit));
  }

  const asks = () => screen.queryByText(/The plan open in the editor/);

  it("warns in one line before anything is sent, and Launch without a plan sends and records none", async () => {
    await pad(craftId("VAB", "Lander"));
    await userEvent.click(
      await screen.findByRole("button", { name: /^Launch Mun Hopper/ }),
    );
    expect(asks()?.textContent).toBe(
      "The plan open in the editor, Lander plan, was made for Lander. You are launching Mun Hopper.",
    );
    expect(sent()).toEqual([]);
    await userEvent.click(
      screen.getByRole("button", { name: "Launch Mun Hopper without a plan" }),
    );
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(applied()[mine]).toBeUndefined();
  });

  it("launches with the open plan on request and records it against the craft launched", async () => {
    await pad(craftId("VAB", "Lander"));
    await userEvent.click(
      await screen.findByRole("button", { name: /^Launch Mun Hopper/ }),
    );
    await userEvent.click(
      screen.getByRole("button", {
        name: "Launch Mun Hopper with Lander plan",
      }),
    );
    await waitFor(() => expect(sent()).toHaveLength(1));
    expect(applied()[mine]).toBe("p");
  });

  it("sends nothing on Cancel", async () => {
    await pad(craftId("VAB", "Lander"));
    await userEvent.click(
      await screen.findByRole("button", { name: /^Launch Mun Hopper/ }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => {});
    expect(sent()).toEqual([]);
    expect(asks()).toBeNull();
    expect(applied()[mine]).toBeUndefined();
  });

  it("does not warn when no plan is open", async () => {
    await pad();
    expect(asks()).toBeNull();
    expect(
      await screen.findByRole("button", { name: /^Launch Mun Hopper/ }),
    ).toBeInTheDocument();
  });

  it("does not warn when the open plan was made for the craft being launched", async () => {
    await pad(craftId("VAB", SHIP));
    await userEvent.click(
      await screen.findByRole("button", { name: /^Launch Mun Hopper/ }),
    );
    expect(asks()).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });
});
