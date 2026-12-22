import { clearActionHandlers, DashboardItemContext } from "@ksp-gonogo/core";
import { act, render, screen, waitFor, within } from "@ksp-gonogo/test-utils";
import { visibleText } from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { ExperimentsComponent } from "./index";

/**
 * Continuous instruments and the lab's run state, off the real stream: a row
 * that runs over time has a running or stopped switch in the card's control slot
 * where a one-shot one offers Deploy, and the lab card carries the same switch.
 */
const renderedTrees: Array<() => void> = [];

afterEach(() => {
  for (const unmount of renderedTrees) unmount();
  renderedTrees.length = 0;
  clearActionHandlers();
});

const CONTINUOUS = {
  partId: "1001",
  partName: "Seismic Array",
  experimentId: "seismicScan",
  title: "Seismic Scan",
  deployed: null,
  inoperable: false,
  rerunnable: null,
  resettable: null,
  holdsData: false,
  continuous: true,
};

function mount() {
  const fixture = setupStreamFixture({ suspendFrames: true, pinnedUt: 10 });
  const { unmount } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "so-continuous" }}>
        <ExperimentsComponent id="so-continuous" w={9} h={10} />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  renderedTrees.push(unmount);
  return fixture;
}

/** Which side of a switch is lit: its word, or null when neither is. */
function litSide(group: HTMLElement): string | null {
  const lit = within(group)
    .getAllByRole("button")
    .find((side) => side.getAttribute("aria-pressed") === "true");
  return lit?.getAttribute("aria-label") ?? null;
}

describe("Experiments: continuous instruments", () => {
  it("lights Stopped, with no Deploy, on a stopped continuous row and counts none as running", async () => {
    const fixture = mount();
    act(() => {
      fixture.emit("science.experiments", []);
      fixture.emit("science.instruments", [
        { ...CONTINUOUS, running: false, producing: false },
      ]);
    });

    expect(litSide(await screen.findByRole("group", { name: /^Run / }))).toBe(
      "Stopped",
    );
    expect(screen.queryByRole("button", { name: "Deploy" })).toBeNull();
    expect(visibleText()).toContain("0 running");
    expect(visibleText()).not.toContain("deployed");
  });

  it("lights Running on a running row, shows the issue, and counts it as running", async () => {
    const fixture = mount();
    act(() => {
      fixture.emit("science.experiments", []);
      fixture.emit("science.instruments", [
        {
          ...CONTINUOUS,
          running: true,
          producing: false,
          runIssue: "No electric charge",
        },
        {
          ...CONTINUOUS,
          partId: "1002",
          partName: "Gravity Scanner",
          experimentId: "gravityScan",
          title: "Gravity Scan",
          running: true,
          producing: true,
        },
      ]);
    });

    const switches = await screen.findAllByRole("group", { name: /^Run / });
    expect(switches.map(litSide)).toEqual(["Running", "Running"]);
    expect(screen.getByText("No electric charge")).toBeInTheDocument();
    expect(visibleText()).toContain("2 running");
  });

  it("keeps Deploy on an instrument that is not continuous", async () => {
    const fixture = mount();
    act(() => {
      fixture.emit("science.experiments", []);
      fixture.emit("science.instruments", [
        {
          partId: "77",
          partName: "Thermometer",
          experimentId: "temperatureScan",
          deployed: false,
          inoperable: false,
          rerunnable: true,
          resettable: true,
          holdsData: false,
          continuous: false,
        },
      ]);
    });

    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Deploy" }),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByRole("group", { name: /^Run / })).toBeNull();
  });
});

describe("Experiments: the lab's run state", () => {
  const LAB = {
    partId: "2001",
    partName: "Mobile Processing Lab MPL-LG-2",
    dataStored: 320,
    dataStorage: 750,
    storedScience: 12,
    processingData: false,
    statusText: "Operational",
    scientistCount: 2,
    scienceRate: 4.5,
    scienceCap: 500,
    isOperational: true,
    valueModel: "stock",
  };

  it("lights Stopped on a lab whose research is off", async () => {
    const fixture = mount();
    act(() => {
      fixture.emit("science.experiments", []);
      fixture.emit("science.instruments", [CONTINUOUS]);
      fixture.emit("science.lab", [
        { ...LAB, running: false, producing: false },
      ]);
    });

    expect(
      litSide(await screen.findByRole("group", { name: /^Research on / })),
    ).toBe("Stopped");
  });

  it("lights Running on a running lab and says why it is idle", async () => {
    const fixture = mount();
    act(() => {
      fixture.emit("science.experiments", []);
      fixture.emit("science.instruments", [CONTINUOUS]);
      fixture.emit("science.lab", [
        {
          ...LAB,
          running: true,
          producing: false,
          runIssue: "Not enough power",
        },
      ]);
    });

    expect(
      litSide(await screen.findByRole("group", { name: /^Research on / })),
    ).toBe("Running");
    expect(screen.getByText("Not enough power")).toBeInTheDocument();
  });

  it("lights neither side when the provider could not read whether research is on", async () => {
    const fixture = mount();
    act(() => {
      fixture.emit("science.experiments", []);
      fixture.emit("science.instruments", [CONTINUOUS]);
      fixture.emit("science.lab", [{ ...LAB, running: null }]);
    });

    await waitFor(() =>
      expect(screen.getByText(LAB.partName)).toBeInTheDocument(),
    );
    const research = screen.getByRole("group", { name: /^Research on / });
    expect(litSide(research)).toBeNull();
    for (const side of within(research).getAllByRole("button")) side.click();
    expect(fixture.transport.sentCommands).toEqual([]);
  });
});
