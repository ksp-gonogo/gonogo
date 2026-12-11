import { DashboardItemContext } from "@ksp-gonogo/core";
import { act, fireEvent, render, screen, within } from "@ksp-gonogo/test-utils";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { perItemGateReport } from "../test/perItemGate";
import {
  type MockDataSourceFixture,
  setupMockDataSource,
  teardownMockDataSource,
} from "../test/setupMockDataSource";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { LaunchDirectorComponent } from "./index";

/** The craft list: searching it by name, and the crew and launch control opening under the picked craft. */

const PAD = {
  name: "LaunchPad",
  displayName: "Launchpad",
  editorFacility: "VAB",
  bodyIndex: 1,
  isStock: true,
  padOccupied: false,
  padVesselTitle: null,
};

const RUNWAY = {
  ...PAD,
  name: "Runway",
  displayName: "Island Airfield",
  editorFacility: "SPH",
};

function craft(name: string) {
  return {
    name,
    file: name,
    partCount: 4,
    totalMass: 0.5,
    facility: "VAB",
    facilityOrdinal: 1,
    requiresFunds: 500,
    missingParts: [],
  };
}

describe("LaunchDirector craft list", () => {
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
        <DashboardItemContext.Provider value={{ instanceId: "ld" }}>
          <LaunchDirectorComponent id="ld" h={18} />
        </DashboardItemContext.Provider>
      </stream.Provider>,
    );
  }

  function emit(
    sites: unknown[],
    ships: string[],
    roster: unknown[] = [
      {
        name: "Jeb",
        trait: "Pilot",
        experienceLevel: 3,
        available: true,
        unavailableReason: "",
        standing: 2,
        situation: "Available",
      },
    ],
  ) {
    act(() => {
      stream.emit("career.status", {
        balances: { funds: 100_000, reputation: 0, science: 0 },
        facilities: null,
        contracts: null,
        strategies: null,
        tech: null,
      });
      stream.emit("spaceCenter.launchSites", sites);
      stream.emit("spaceCenter.savedShips", ships.map(craft));
      stream.emit("spaceCenter.crewRoster", roster);
    });
  }

  it("lists exactly the launch sites the mod reported", async () => {
    renderWidget();
    emit([PAD, RUNWAY], ["Probe"]);

    expect(await screen.findByText("Launchpad")).toBeInTheDocument();
    expect(screen.getByText("Island Airfield")).toBeInTheDocument();
    expect(document.querySelectorAll("[data-pad-row]")).toHaveLength(2);
  });

  it("prices a craft that costs nothing to launch, as a zero rather than no figure", async () => {
    renderWidget();
    emit([PAD], []);
    act(() => {
      stream.emit("spaceCenter.savedShips", [
        { ...craft("Built Hawk"), requiresFunds: 0 },
        { ...craft("Unbuilt Trainer"), requiresFunds: 339 },
      ]);
    });

    const built = (await screen.findByText("Built Hawk")).closest(
      "[data-ship-row]",
    ) as HTMLElement;
    const unbuilt = screen
      .getByText("Unbuilt Trainer")
      .closest("[data-ship-row]") as HTMLElement;
    expect(within(unbuilt).getByText(/339/)).toBeInTheDocument();
    expect(within(built).getByText(/^0/)).toBeInTheDocument();
  });

  it("narrows the craft by name as the operator types", async () => {
    const user = userEvent.setup();
    renderWidget();
    emit([PAD], ["Station Core", "Station Module", "Mun Hopper"]);

    await user.type(
      await screen.findByRole("searchbox", { name: "Search craft" }),
      "station",
    );

    expect(screen.getByText("Station Core")).toBeInTheDocument();
    expect(screen.getByText("Station Module")).toBeInTheDocument();
    expect(screen.queryByText("Mun Hopper")).not.toBeInTheDocument();
  });

  it("does not count a craft ready that the launch gate refuses, and says why on its row", async () => {
    renderWidget();
    emit([PAD], ["Rolling Out", "On The Pad"]);
    act(() => {
      stream.emit(
        "system.uplink.gates",
        perItemGateReport("ksp.launch", "shipName", {
          "Rolling Out": {
            errorCode: "notReady",
            detail: '"Rolling Out" is still rolling out to the pad',
          },
        }),
      );
    });

    expect(await screen.findByText(/1\/2 ready/i)).toBeInTheDocument();
    const rows = Array.from(document.querySelectorAll("[data-ship-row]"));
    const rolling = rows.find((r) => r.textContent?.includes("Rolling Out"));
    expect(rolling?.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.querySelector('[data-tooltip*="still rolling out"]'),
    ).not.toBeNull();
  });

  it("marks a craft that needs crew as not ready while no kerbal is free, before any press", async () => {
    renderWidget();
    emit(
      [PAD],
      [],
      [
        {
          name: "Jeb",
          trait: "Pilot",
          experienceLevel: 3,
          available: false,
          unavailableReason: "Assigned to a flight",
          standing: 1,
          situation: "Assigned",
        },
      ],
    );
    act(() => {
      stream.emit("spaceCenter.savedShips", [
        {
          ...craft("Plane"),
          crewSeats: 2,
          canFlyUnmanned: false,
          minimumCrew: 1,
        },
        {
          ...craft("Probe"),
          crewSeats: 0,
          canFlyUnmanned: true,
          minimumCrew: 0,
        },
      ]);
    });

    expect(await screen.findByText(/1\/2 ready/i)).toBeInTheDocument();
    const rows = Array.from(document.querySelectorAll("[data-ship-row]"));
    const plane = rows.find((r) => r.textContent?.includes("Plane"));
    const probe = rows.find((r) => r.textContent?.includes("Probe"));
    expect(plane?.getAttribute("aria-disabled")).toBe("true");
    expect(probe?.getAttribute("aria-disabled")).toBe("false");
  });

  it("offers no unmanned launch of a craft that needs crew, and asks for the crew instead", async () => {
    const user = userEvent.setup();
    renderWidget();
    emit([PAD], []);
    act(() => {
      stream.emit("spaceCenter.savedShips", [
        {
          ...craft("Plane"),
          crewSeats: 2,
          canFlyUnmanned: false,
          minimumCrew: 1,
        },
      ]);
    });

    await user.click(await screen.findByText("Plane"));

    expect(screen.queryByText(/Launch Plane unmanned/i)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Launch Plane" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByText(/Pick at least 1 crew to launch Plane/i),
    ).toBeVisible();

    await user.click(screen.getByText(/Jeb/));
    expect(screen.getByText(/Launch Plane \(1 crew\)/i)).toBeInTheDocument();
  });

  it("darkens the launch control and says so when more crew are picked than the craft has seats", async () => {
    const user = userEvent.setup();
    renderWidget();
    const kerbal = (name: string) => ({
      name,
      trait: "Pilot",
      experienceLevel: 3,
      available: true,
      unavailableReason: "",
      standing: 2,
      situation: "Available",
    });
    emit([PAD], [], [kerbal("Jeb"), kerbal("Bill")]);
    act(() => {
      stream.emit("spaceCenter.savedShips", [
        { ...craft("Probe"), crewSeats: 1 },
      ]);
    });

    await user.click(await screen.findByText("Probe"));
    await user.click(screen.getByText(/Jeb/));
    await user.click(screen.getByText(/Bill/));

    expect(
      screen.getByRole("button", { name: "Launch Probe" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByText("2 crew selected for 1 seat: deselect 1"),
    ).toBeVisible();
  });

  it("keeps the launch control on screen, dark, before a craft is picked", async () => {
    renderWidget();
    emit([PAD], ["Mun Hopper"]);

    expect(
      await screen.findByRole("button", { name: "Launch" }),
    ).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Pick a craft to launch")).toBeVisible();
  });

  it("says when no craft matches", async () => {
    const user = userEvent.setup();
    renderWidget();
    emit([PAD], ["Mun Hopper"]);

    await user.type(
      await screen.findByRole("searchbox", { name: "Search craft" }),
      "zzz",
    );

    expect(screen.getByText(/No craft match/)).toBeInTheDocument();
  });

  it("holds the open craft's room after a pick further down until the pointer leaves the list", async () => {
    // jsdom lays nothing out, so the open detail is given a height to hold.
    const offsetHeight = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "offsetHeight",
    );
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get: () => 84,
    });
    try {
      const user = userEvent.setup();
      renderWidget();
      emit([PAD], ["Alpha", "Bravo", "Charlie"]);

      await user.click(await screen.findByText("Alpha"));
      await user.click(screen.getByText("Charlie"));

      const rows = Array.from(document.querySelectorAll("[data-ship-row]"));
      const alpha = rows.find((r) => r.textContent?.includes("Alpha"));
      const bravo = rows.find((r) => r.textContent?.includes("Bravo"));
      const held = document.querySelector(
        '[aria-hidden="true"][style*="84px"]',
      ) as HTMLElement;
      // Between Alpha's row and Bravo's, where Alpha's crew and launch control were.
      expect(
        (alpha as Element).compareDocumentPosition(held) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        held.compareDocumentPosition(bravo as Element) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();

      fireEvent.mouseLeave(held.parentElement as HTMLElement);
      expect(
        document.querySelector('[aria-hidden="true"][style*="84px"]'),
      ).toBeNull();
    } finally {
      if (offsetHeight) {
        Object.defineProperty(
          HTMLElement.prototype,
          "offsetHeight",
          offsetHeight,
        );
      }
    }
  });

  it("opens the crew and the launch control directly under the picked craft", async () => {
    const user = userEvent.setup();
    renderWidget();
    emit([PAD], ["Alpha", "Bravo", "Charlie"]);

    await user.click(await screen.findByText("Bravo"));

    const rows = Array.from(document.querySelectorAll("[data-ship-row]"));
    const bravo = rows.find((r) => r.textContent?.includes("Bravo"));
    const charlie = rows.find((r) => r.textContent?.includes("Charlie"));
    const launch = screen.getByRole("button", { name: /Launch Bravo/i });
    const jeb = screen.getByText("Jeb");
    // In reading order: Bravo's row, its crew and launch control, then the craft after it.
    for (const control of [jeb, launch]) {
      expect(
        (bravo as Element).compareDocumentPosition(control) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        control.compareDocumentPosition(charlie as Element) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
  });
});
