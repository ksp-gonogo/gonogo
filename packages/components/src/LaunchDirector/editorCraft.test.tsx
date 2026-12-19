import { DashboardItemContext, type VesselTopology } from "@ksp-gonogo/core";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetPlanStoreCache } from "../FlightPlan/planStore";
import {
  type MockDataSourceFixture,
  setupMockDataSource,
  teardownMockDataSource,
} from "../test/setupMockDataSource";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { topologyToVesselPartsWire } from "../test/topologyToVesselPartsWire";
import fuellinePostStage2 from "../VesselSchematic/__fixtures__/fuelline-tester-poststage2.json";
import { LaunchDirectorComponent } from "./index";

const ID = "ld";

const EDITOR_PARTS = topologyToVesselPartsWire(
  fuellinePostStage2["v.topology"] as VesselTopology,
).parts;

const SHIPS = [
  { name: "Mun Hopper", file: "Mun Hopper", facility: "VAB", ordinal: 1 },
  { name: "MkI", file: "MkI", facility: "VAB", ordinal: 1 },
  { name: "Twin", file: "Twin A", facility: "VAB", ordinal: 1 },
  { name: "Twin", file: "Twin B", facility: "VAB", ordinal: 1 },
];

describe("LaunchDirector craft open in the editor", () => {
  let cmdFixture: MockDataSourceFixture;
  let stream: ReturnType<typeof setupStreamFixture>;

  beforeEach(async () => {
    cmdFixture = await setupMockDataSource({ keys: [] });
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
  });

  afterEach(() => {
    teardownMockDataSource(cmdFixture);
  });

  function renderWidget() {
    return render(
      <stream.Provider>
        <DashboardItemContext.Provider value={{ instanceId: ID }}>
          <LaunchDirectorComponent id={ID} h={18} />
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
  }

  function sent(command: string) {
    return stream.transport.sentCommands.filter((c) => c.command === command);
  }

  function emitEditor(scene: string, craft: string | null, missing = false) {
    act(() => {
      stream.emit("career.status", {
        balances: { funds: 100_000, reputation: 0, science: 0 },
        facilities: null,
        contracts: null,
        strategies: null,
        tech: null,
      });
      stream.emit("spaceCenter.scene", { scene, launchSite: "LaunchPad" });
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
      stream.emit(
        "spaceCenter.savedShips",
        SHIPS.map((s) => ({
          name: s.name,
          file: s.file,
          partCount: 4,
          totalMass: 1,
          facility: s.facility,
          facilityOrdinal: s.ordinal,
          requiresFunds: 100,
          missingParts: missing && s.file === "MkI" ? ["fancyPart"] : [],
        })),
      );
      stream.emit("spaceCenter.crewRoster", []);
      if (craft !== null) {
        stream.emit("editor.craft", {
          name: craft,
          facility: 1,
          mass: { kind: "t", value: 12.5 },
        } as never);
      }
    });
  }

  it("lists the live editor craft first, tagged and selected by default", async () => {
    renderWidget();
    emitEditor("Editor", "Brand New");

    const row = (await screen.findByText("Brand New")).closest(
      "[data-ship-row]",
    );
    expect(row).toHaveTextContent("In VAB");
    expect(row).toHaveAttribute("aria-pressed", "true");
    expect(row).toHaveAttribute("data-live-craft");
    expect(document.querySelector("[data-ship-row]")).toBe(row);
    expect(screen.getByText("Mun Hopper")).toBeInTheDocument();
  });

  it("draws the side view of the craft open in the editor", async () => {
    renderWidget();
    emitEditor("Editor", "Brand New");
    await screen.findByText("Brand New");
    act(() => {
      stream.emit("editor.parts", { revision: 1, parts: EDITOR_PARTS });
    });

    expect(await screen.findByLabelText("Ship diagram")).toBeInTheDocument();
  });

  it("leaves the saved file of the same name an ordinary entry", async () => {
    renderWidget();
    emitEditor("Editor", "Mun Hopper");

    await screen.findAllByText("Mun Hopper");
    expect(screen.getAllByText("In VAB")).toHaveLength(1);
    expect(screen.queryByText(/is not saved/)).not.toBeInTheDocument();
    expect(screen.queryByText(/saved files/)).not.toBeInTheDocument();
  });

  it("launches the live craft unsaved from the selected pad, after arming", async () => {
    const user = userEvent.setup();
    renderWidget();
    emitEditor("Editor", "Brand New");

    await user.click(await screen.findByText("Launch Brand New"));
    expect(sent("ksp.launchEditorCraft")).toEqual([]);
    await user.click(screen.getByText(/Confirm launch/i));

    await waitFor(() =>
      expect(sent("ksp.launchEditorCraft")[0]).toMatchObject({
        args: { site: "LaunchPad" },
      }),
    );
    expect(sent("ksp.launch")).toEqual([]);
  });

  it("records the craft a launch was sent from, so the vessel takes its plan", async () => {
    const user = userEvent.setup();
    resetPlanStoreCache();
    localStorage.clear();
    renderWidget();
    emitEditor("Editor", "Brand New");
    const launch = await screen.findByText("Launch Brand New");
    act(() => {
      stream.emit("ksp.saves", {
        save: "Apollo",
        quicksave: null,
        previousQuicksave: null,
      });
    });

    await user.click(launch);
    await user.click(screen.getByText(/Confirm launch/i));

    await waitFor(() =>
      expect(
        JSON.parse(
          localStorage.getItem("gonogo.flightPlans.launchIntents") ?? "{}",
        ),
      ).toMatchObject({ Apollo: { craft: "craft:VAB/Brand New" } }),
    );
  });

  it("shows the game's refusal beside the control", async () => {
    stream.transport.setCommandHandler((command) =>
      command === "ksp.launchEditorCraft"
        ? { success: false, errorCode: "wrongScene", detail: "Part is locked" }
        : { success: true },
    );
    const user = userEvent.setup();
    renderWidget();
    emitEditor("Editor", "Brand New");

    await user.click(await screen.findByText("Launch Brand New"));
    await user.click(screen.getByText(/Confirm launch/i));

    await waitFor(() =>
      expect(
        document.querySelector(
          '[data-launch-action="arm-launch"][data-command-phase="refused"]',
        ),
      ).not.toBeNull(),
    );
  });

  it("lists no live craft in the Space Center", async () => {
    renderWidget();
    emitEditor("SpaceCenter", "Brand New");

    await screen.findByText("Mun Hopper");
    expect(screen.queryByText("In VAB")).not.toBeInTheDocument();
  });
});
