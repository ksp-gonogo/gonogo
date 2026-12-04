import { DashboardItemContext } from "@ksp-gonogo/core";
import { act, fireEvent, render, screen } from "@ksp-gonogo/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type MockDataSourceFixture,
  setupMockDataSource,
  teardownMockDataSource,
} from "../test/setupMockDataSource";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { LaunchDirectorComponent } from "./index";

const ID = "ld";

const site = (name: string, displayName: string, facility: string) => ({
  name,
  displayName,
  editorFacility: facility,
  bodyIndex: 1,
  isStock: true,
  padOccupied: null,
  padVesselTitle: null,
});

describe("LaunchDirector pad list", () => {
  let cmdFixture: MockDataSourceFixture;
  let stream: ReturnType<typeof setupStreamFixture>;

  beforeEach(async () => {
    cmdFixture = await setupMockDataSource({ keys: [] });
    stream = setupStreamFixture({ pinnedUt: 10, suspendFrames: true });
    // jsdom has no layout, so the open pad's detail is given a height to hold.
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(120);
  });

  afterEach(() => {
    vi.restoreAllMocks();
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

  function emitPads() {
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
        site("LaunchPad", "KSC Pad", "VAB"),
        site("Runway", "KSC Runway", "SPH"),
      ]);
      stream.emit("spaceCenter.savedShips", []);
      stream.emit("spaceCenter.crewRoster", []);
    });
  }

  const spacer = () =>
    document.querySelector<HTMLElement>(
      '[aria-hidden="true"][style*="height"]',
    );

  it("keeps the room the closed pad took until the pointer leaves the list", async () => {
    const user = userEvent.setup();
    renderWidget();
    emitPads();

    await user.click(await screen.findByText("KSC Runway"));
    expect(spacer()).toHaveStyle({ height: "120px" });

    const list = document.querySelector<HTMLElement>(
      "[data-pad-list]",
    ) as HTMLElement;
    fireEvent.mouseLeave(list);
    expect(spacer()).toBeNull();
  });

  it("holds nothing when the pad picked is above the open one", async () => {
    const user = userEvent.setup();
    renderWidget();
    emitPads();

    await user.click(await screen.findByText("KSC Runway"));
    fireEvent.mouseLeave(
      document.querySelector<HTMLElement>("[data-pad-list]") as HTMLElement,
    );
    await user.click(screen.getByText("KSC Pad"));
    expect(spacer()).toBeNull();
  });
});
