import {
  clearAugments,
  DashboardItemContext,
  getComponent,
  registerAugment,
} from "@ksp-gonogo/core";
import {
  CatalogContact,
  RosterCommsControlSource,
} from "@ksp-gonogo/sitrep-sdk";
import { act, render, screen, waitFor } from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import {
  expectNoA11yViolations,
  visibleText,
} from "@ksp-gonogo/ui-kit/testing";
import { afterEach, describe, expect, it } from "vitest";
import { setupStreamFixture } from "../test/setupStreamFixture";
import { VesselCatalogComponent } from "./index";

/** VesselCatalog runs entirely off the real stream: `trackingStation.catalog` for the roster, `trackingStation.bodies` for body names. */

const BODIES = {
  bodies: [
    { index: 0, name: "Kerbin" },
    { index: 1, name: "Mun" },
    { index: 2, name: "Duna" },
    { index: 3, name: "Eve" },
  ],
};

const MIXED = {
  entries: [
    {
      vesselId: "v-station-1",
      name: "Kerbin Station Alpha",
      vesselType: 1,
      situation: 3,
      bodyIndex: 0,
      crewCount: 6,
      crewCapacity: 6,
      commsConnected: true,
      commsControlSource: RosterCommsControlSource.Full,
      commsRouteHops: 1,
    },
    {
      vesselId: "v-probe-mun",
      name: "Munar Relay Probe",
      vesselType: 3,
      situation: 3,
      bodyIndex: 1,
      crewCount: 0,
      crewCapacity: 0,
      commsConnected: true,
      commsControlSource: RosterCommsControlSource.Partial,
      commsRouteHops: 2,
    },
    {
      vesselId: "v-lander-duna",
      name: "Duna Lander Bravo",
      vesselType: 2,
      situation: 0,
      bodyIndex: 2,
      crewCount: 2,
      crewCapacity: 3,
      commsConnected: true,
      commsControlSource: RosterCommsControlSource.Partial,
      commsRouteHops: 2,
    },
    {
      // A real CommNet "no link home": a confirmed ops fact, not an absence.
      vesselId: "v-orbiter-eve",
      name: "Eve Orbiter Charlie",
      vesselType: 0,
      situation: 3,
      bodyIndex: 3,
      crewCount: 1,
      crewCapacity: 1,
      commsConnected: false,
      commsControlSource: RosterCommsControlSource.None,
    },
    {
      // No crew, comms or body fields: the producer could not read this tick. Unknown is not filtered, and must render as unknown, never a fabricated zero or no-link.
      vesselId: "v-unresolved",
      name: "New Contact",
      vesselType: 14,
      situation: 2,
    },
  ],
};

/** Every non-craft `VesselType` the roster must filter out, plus one real craft and one unclassified contact as controls. */
const NON_CRAFT = {
  entries: [
    {
      vesselId: "v-craft",
      name: "Craft One",
      vesselType: 4, // Rover
      situation: 0,
      bodyIndex: 0,
      crewCount: 1,
      crewCapacity: 1,
      commsControlSource: RosterCommsControlSource.Full,
      commsRouteHops: 1,
    },
    {
      vesselId: "v-eva",
      name: "Jebediah on EVA",
      vesselType: 7, // EVA
      situation: 5,
    },
    {
      vesselId: "v-flag",
      name: "Flag Planted at KSC",
      vesselType: 8, // Flag
      situation: 0,
    },
    {
      // Debris never gets a CommNetVessel, so omitted comms is its permanent state. Must not render.
      vesselId: "v-debris",
      name: "Stage 2 Debris",
      vesselType: 9, // Debris
      situation: 3,
      bodyIndex: 0,
      crewCount: 0,
      crewCapacity: 0,
    },
    {
      // Space objects get no CommNetVessel either. Must not render.
      vesselId: "v-asteroid",
      name: "Ast. XC7-142",
      vesselType: 10, // SpaceObject
      situation: 3,
      bodyIndex: 0,
      crewCount: 0,
      crewCapacity: 0,
    },
    {
      vesselId: "v-sci-controller",
      name: "Deployed Science Controller",
      vesselType: 11, // DeployedScienceController
      situation: 0,
    },
    {
      vesselId: "v-sci-part",
      name: "Deployed Science Part",
      vesselType: 12, // DeployedSciencePart
      situation: 0,
    },
    {
      vesselId: "v-dropped-part",
      name: "Dropped Part",
      vesselType: 13, // DroppedPart
      situation: 0,
    },
    {
      // Unclassified, NOT a confirmed non-craft type - must still render.
      vesselId: "v-unclassified",
      name: "New Contact",
      vesselType: 14, // Unknown
      situation: 2,
    },
  ],
};

const ALL_LINKED = {
  entries: [
    {
      vesselId: "v-a",
      name: "Station Alpha",
      vesselType: 1,
      situation: 3,
      bodyIndex: 0,
      crewCount: 6,
      crewCapacity: 6,
      commsControlSource: RosterCommsControlSource.Full,
      commsRouteHops: 1,
    },
    {
      vesselId: "v-b",
      name: "ComSat 1",
      vesselType: 3,
      situation: 3,
      bodyIndex: 0,
      crewCount: 0,
      crewCapacity: 0,
      commsControlSource: RosterCommsControlSource.Full,
      commsRouteHops: 1,
    },
    {
      vesselId: "v-c",
      name: "Transfer Vehicle",
      vesselType: 0,
      situation: 3,
      bodyIndex: 0,
      crewCount: 3,
      crewCapacity: 4,
      commsControlSource: RosterCommsControlSource.Partial,
      commsRouteHops: 2,
    },
  ],
};

const renderedTrees: Array<() => void> = [];

function newFixture() {
  return setupStreamFixture({
    pinnedUt: 10,
    suspendFrames: true,
  });
}

function renderRoster(
  fixture: ReturnType<typeof newFixture>,
  size = { w: 8, h: 10 },
) {
  const { unmount, container } = render(
    <fixture.Provider>
      <DashboardItemContext.Provider value={{ instanceId: "fleet-test" }}>
        <VesselCatalogComponent
          config={{}}
          id="fleet-test"
          w={size.w}
          h={size.h}
        />
      </DashboardItemContext.Provider>
    </fixture.Provider>,
  );
  renderedTrees.push(unmount);
  return container;
}

afterEach(() => {
  for (const unmount of renderedTrees) unmount();
  renderedTrees.length = 0;
  clearAugments();
});

describe("VesselCatalogComponent", () => {
  it("does not need a vessel in flight, since the roster lists every craft from the Space Center too", () => {
    const vesselTopics = (
      getComponent("vessel-catalog")?.channels ?? []
    ).filter((topic) => /^(vessel|dv|eva)\./.test(topic));
    expect(vesselTopics).toEqual([]);
  });

  it("renders a row per vessel with identity, body, crew and link", async () => {
    const fixture = newFixture();
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.bodies", BODIES);
      fixture.emit("trackingStation.catalog", MIXED);
    });
    await waitFor(() => {
      expect(screen.getByText("Kerbin Station Alpha")).toBeInTheDocument();
    });
    // One row per vessel.
    expect(screen.getByText("Munar Relay Probe")).toBeInTheDocument();
    expect(screen.getByText("Duna Lander Bravo")).toBeInTheDocument();
    expect(screen.getByText("Eve Orbiter Charlie")).toBeInTheDocument();
    expect(screen.getByText("New Contact")).toBeInTheDocument();
    // Body names resolved via trackingStation.bodies; the unresolved contact has none.
    expect(screen.getByText("Kerbin")).toBeInTheDocument();
    expect(screen.getByText("Mun")).toBeInTheDocument();
    expect(screen.getByText("Duna")).toBeInTheDocument();
    expect(screen.getByText("Eve")).toBeInTheDocument();
    // The probe's honest 0/0 renders; only the unresolved contact shows the null token for crew.
    expect(visibleText()).toContain("0/0");
    expect(visibleText()).toContain("6/6");
    expect(visibleText()).toContain("2/3");
    expect(visibleText()).toContain("1/1");
    // Null tokens: the unresolved contact's Body cell, Crew cell and "unknown" Link tag, three in total.
    expect(screen.getAllByText(NULL_DISPLAY)).toHaveLength(3);
    // Comms link tags: direct / relay / none / unknown.
    expect(screen.getByText("DIRECT")).toBeInTheDocument();
    expect(screen.getAllByText("RELAY")).toHaveLength(2);
    expect(screen.getByText("NONE")).toBeInTheDocument();
  });

  it("reads a link whose control level the producer could not name as linked, not as no link", async () => {
    const fixture = newFixture();
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.bodies", BODIES);
      fixture.emit("trackingStation.catalog", {
        entries: [
          {
            vesselId: "v-unnamed-level",
            name: "Unnamed Level Probe",
            vesselType: 0,
            situation: 3,
            bodyIndex: 0,
            crewCount: 0,
            crewCapacity: 0,
            commsConnected: true,
            commsControlSource: RosterCommsControlSource.Unknown,
          },
        ],
      });
    });
    expect(await screen.findByText("Unnamed Level Probe")).toBeInTheDocument();
    expect(screen.queryByText("NONE")).toBeNull();
    // The link is reported and only its route is not, so the row says linked.
    expect(screen.getByText("LINKED")).toBeInTheDocument();
  });

  it("filters non-craft vessel types out of the roster, keeping real craft and one unclassified contact", async () => {
    const fixture = newFixture();
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.catalog", NON_CRAFT);
    });
    await waitFor(() => {
      expect(screen.getByText("Craft One")).toBeInTheDocument();
    });
    // The one truly-unclassified entry still renders (never silently dropped) alongside the real craft.
    expect(screen.getByText("New Contact")).toBeInTheDocument();
    // Every confirmed non-craft type is filtered out entirely.
    expect(screen.queryByText("Jebediah on EVA")).not.toBeInTheDocument();
    expect(screen.queryByText("Flag Planted at KSC")).not.toBeInTheDocument();
    expect(screen.queryByText("Stage 2 Debris")).not.toBeInTheDocument();
    expect(screen.queryByText("Ast. XC7-142")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Deployed Science Controller"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Deployed Science Part")).not.toBeInTheDocument();
    expect(screen.queryByText("Dropped Part")).not.toBeInTheDocument();
  });

  it("rolls the fleet up into a comms-coverage badge and meter, never a health verdict", async () => {
    const fixture = newFixture();
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.bodies", BODIES);
      fixture.emit("trackingStation.catalog", MIXED);
    });
    await waitFor(() => {
      expect(screen.getByText("Kerbin Station Alpha")).toBeInTheDocument();
    });
    // One vessel has no link (the orbiter); the unresolved contact is unknown, not unlinked.
    expect(visibleText()).toContain("1 Not Linked");
    expect(
      screen.getByRole("meter", { name: "Comms coverage" }),
    ).toHaveAttribute("aria-valuenow", "75");
    expect(visibleText()).toMatch(/3 linked/);
    expect(visibleText()).toMatch(/1 no link/);
    expect(visibleText()).toMatch(/1 unknown/);
  });

  it("folds body and crew under the vessel name at the minimum width, so the name keeps its room", async () => {
    const fixture = newFixture();
    renderRoster(fixture, { w: 5, h: 7 });
    act(() => {
      fixture.emit("trackingStation.bodies", BODIES);
      fixture.emit("trackingStation.catalog", MIXED);
    });
    await screen.findByText("Kerbin Station Alpha");
    expect(screen.queryByText("Crew")).toBeNull();
    expect(screen.queryByText("Body")).toBeNull();
    expect(screen.getByText("Kerbin · 6/6")).toBeInTheDocument();
  });

  it("shows an All Linked badge and a full meter when every vessel has a link", async () => {
    const fixture = newFixture();
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.bodies", BODIES);
      fixture.emit("trackingStation.catalog", ALL_LINKED);
    });
    await waitFor(() => {
      expect(screen.getByText("Station Alpha")).toBeInTheDocument();
    });
    expect(screen.getByText("All Linked")).toBeInTheDocument();
    expect(
      screen.getByRole("meter", { name: "Comms coverage" }),
    ).toHaveAttribute("aria-valuenow", "100");
  });

  it("renders a bound vessel-catalog.updates augment per vessel row, carrying identity", async () => {
    registerAugment<"vessel-catalog.updates">({
      id: "test-fleet-update",
      augments: "vessel-catalog.updates",
      component: ({ vesselId }) => (
        <span data-testid="fleet-update" data-vessel={vesselId} />
      ),
    });

    const fixture = newFixture();
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.bodies", BODIES);
      fixture.emit("trackingStation.catalog", ALL_LINKED);
    });

    const updates = await screen.findAllByTestId("fleet-update");
    expect(updates).toHaveLength(3);
    expect(updates.map((u) => u.dataset.vessel)).toEqual(["v-a", "v-b", "v-c"]);
  });

  it("shows a genuinely-empty state once a real empty roster has arrived", async () => {
    const fixture = newFixture();
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.catalog", { entries: [] });
    });
    await waitFor(() => {
      expect(screen.getByText("No vessels tracked")).toBeInTheDocument();
    });
  });

  it("shows a not-available state before any roster has ever arrived, distinct from a genuinely empty fleet", () => {
    const fixture = newFixture();
    renderRoster(fixture);
    expect(
      screen.getByText("Fleet data not available yet"),
    ).toBeInTheDocument();
    expect(screen.queryByText("No vessels tracked")).not.toBeInTheDocument();
  });

  it("has no axe violations", async () => {
    const fixture = newFixture();
    const container = renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.bodies", BODIES);
      fixture.emit("trackingStation.catalog", MIXED);
    });
    await waitFor(() => {
      expect(screen.getByText("Kerbin Station Alpha")).toBeInTheDocument();
    });
    await expectNoA11yViolations(container);
  });

  const ONE_PROBE = {
    entries: [
      {
        vesselId: "v-probe",
        name: "Explorer",
        vesselType: 1,
        situation: 3,
        bodyIndex: 0,
        crewCount: 0,
        crewCapacity: 0,
        commsConnected: true,
        commsControlSource: RosterCommsControlSource.Full,
        commsRouteHops: 1,
      },
    ],
  };

  /** A silent craft with no expected return reads "no contact", never "overdue", and going overdue is not being declared lost. */
  async function renderWithContact(contact: Record<string, unknown>) {
    const fixture = setupStreamFixture({
      pinnedUt: 2_000,
      suspendFrames: true,
    });
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.catalog", ONE_PROBE);
    });
    await screen.findByRole("button", { name: /Explorer signal/i });
    act(() => {
      fixture.emit("trackingStation.catalog", {
        entries: [{ ...ONE_PROBE.entries[0], ...contact }],
      });
    });
    return fixture;
  }

  const SILENT = {
    contact: CatalogContact.Silent,
    lastContactUt: 1_000,
    expectedReturnUt: 2_600,
    overdueAfterUt: 2_600,
  };

  it("counts down to the expected return", async () => {
    await renderWithContact(SILENT);

    // Pinned UT 2000, expected 2600: 10 minutes out. `Unit` splits number and symbol into separate nodes, so the badge's textContent is asserted.
    const badge = await screen.findByText(/reacquire in/i);
    expect(badge.textContent).toContain("10min");
  });

  it("announces an overdue vessel politely, and does not call it lost", async () => {
    await renderWithContact({
      ...SILENT,
      contact: CatalogContact.Overdue,
      expectedReturnUt: 1_800,
      overdueAfterUt: 1_800,
    });

    const overdue = await screen.findByText(/overdue by/i);
    // Pinned UT 2000, expected 1800: 200s late.
    expect(overdue.textContent).toContain("3min 20s");
    expect(overdue.closest("[role='status']")).not.toBeNull();
    expect(screen.queryByText(/lost/i)).toBeNull();
  });

  it("announces a declared loss politely", async () => {
    await renderWithContact({ ...SILENT, contact: CatalogContact.Lost });

    const lost = await screen.findByText(/lost/i);
    expect(lost.closest("[role='status']")).not.toBeNull();
  });

  it("shows no countdown for a craft with no expected return", async () => {
    await renderWithContact({
      ...SILENT,
      expectedReturnUt: null,
      overdueAfterUt: null,
    });

    expect(await screen.findByText(/no contact/i)).toBeInTheDocument();
    expect(screen.queryByText(/overdue/i)).toBeNull();
    expect(screen.queryByText(/reacquire/i)).toBeNull();
  });

  it("shows a per-vessel signal card with the round-trip delay on focus", async () => {
    const fixture = setupStreamFixture({
      suspendFrames: true,
    });
    renderRoster(fixture);
    // The row and its `.link` subscription mount only once trackingStation.catalog arrives, so the delay is emitted after the row renders.
    act(() => {
      fixture.emit("trackingStation.catalog", ONE_PROBE);
    });
    const trigger = await screen.findByRole("button", {
      name: /Explorer signal/i,
    });
    expect(trigger).not.toHaveAttribute("aria-describedby");

    act(() => {
      fixture.emit("trackingStation.vessel.v-probe.link", {
        oneWaySeconds: 4.5,
        connected: true,
      });
    });
    act(() => {
      trigger.focus();
    });
    // The card is portalled to the body, so it is found through the trigger it describes.
    await waitFor(() => {
      const panel = document.getElementById(
        trigger.getAttribute("aria-describedby") ?? "",
      );
      expect(panel).not.toBeNull();
      expect(visibleText(panel as HTMLElement)).toMatch(
        /round-trip[\s~]*9\s*s/i,
      );
    });
  });

  describe("the signal card's Delay line at zero", () => {
    async function cardWith(delay: { oneWaySeconds: number | null }) {
      const fixture = setupStreamFixture({ suspendFrames: true });
      renderRoster(fixture);
      act(() => {
        fixture.emit("trackingStation.catalog", ONE_PROBE);
      });
      const trigger = await screen.findByRole("button", {
        name: /Explorer signal/i,
      });
      act(() => {
        fixture.emit("trackingStation.vessel.v-probe.link", {
          ...delay,
          connected: true,
        });
      });
      act(() => {
        trigger.focus();
      });
      return waitFor(() => {
        const panel = document.getElementById(
          trigger.getAttribute("aria-describedby") ?? "",
        );
        expect(panel).not.toBeNull();
        return panel as HTMLElement;
      });
    }

    const hasDelayTerm = (panel: HTMLElement) =>
      Array.from(panel.querySelectorAll("dt")).some((el) =>
        /^Delay/.test(el.textContent ?? ""),
      );

    it("draws no Delay line for a delay of zero", async () => {
      const panel = await cardWith({ oneWaySeconds: 0 });

      expect(hasDelayTerm(panel)).toBe(false);
    });

    it("draws the line for a delay just above zero", async () => {
      const panel = await cardWith({ oneWaySeconds: 0.0007 });

      expect(hasDelayTerm(panel)).toBe(true);
    });

    it("draws no Delay line for a craft with no path, as before", async () => {
      const panel = await cardWith({ oneWaySeconds: null });

      expect(hasDelayTerm(panel)).toBe(false);
      expect(visibleText(panel)).toMatch(/Link/);
    });
  });

  /** The last `.link` payload before a blackout still claims `connected: true`; the Link row must read the catalog's contact. */
  const BLACKED_OUT_PROBE = {
    entries: [
      {
        ...ONE_PROBE.entries[0],
        commsConnected: false,
        commsControlSource: RosterCommsControlSource.None,
        contact: CatalogContact.Silent,
        lastContactUt: 1_200,
      },
    ],
  };

  function openSignalCard(trigger: HTMLElement): HTMLElement {
    const panel = document.getElementById(
      trigger.getAttribute("aria-describedby") ?? "",
    );
    expect(panel).not.toBeNull();
    return panel as HTMLElement;
  }

  /** One term's value in the signal card, asked of the `<dd>` beside a named `<dt>`: the panel's concatenated text has no word boundaries to anchor a regex. */
  function definitionFor(panel: HTMLElement, term: RegExp): string {
    const dt = Array.from(panel.querySelectorAll("dt")).find((el) =>
      term.test(el.textContent ?? ""),
    );
    return dt?.parentElement?.querySelector("dd")?.textContent ?? "";
  }

  async function renderBlackout() {
    const fixture = setupStreamFixture({
      pinnedUt: 2_000,
      suspendFrames: true,
    });
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.catalog", BLACKED_OUT_PROBE);
    });
    const trigger = await screen.findByRole("button", {
      name: /Explorer signal/i,
    });
    // The frozen pre-blackout .delay frame: what a real client is still holding, claiming a live link.
    act(() => {
      fixture.emit("trackingStation.vessel.v-probe.link", {
        oneWaySeconds: 4.5,
        connected: true,
      });
    });
    act(() => {
      trigger.focus();
    });
    await waitFor(() => expect(openSignalCard(trigger)).not.toBeNull());
    return { fixture, trigger };
  }

  it("does not call a blacked-out link connected, whatever the frozen delay frame says", async () => {
    const { trigger } = await renderBlackout();

    // The row's own chip already reads NONE off live `trackingStation.catalog`; the cell must not contradict it one line below.
    expect(screen.getByText("NONE")).toBeInTheDocument();
    await waitFor(() => {
      expect(definitionFor(openSignalCard(trigger), /^Link$/)).toMatch(
        /no path/i,
      );
    });
    expect(definitionFor(openSignalCard(trigger), /^Link$/)).not.toMatch(
      /connected/i,
    );
  });

  it("marks a light-time held over from before a blackout as last known rather than live", async () => {
    const { trigger } = await renderBlackout();

    // The last measured light-time is still worth showing, but must not read as a live measurement of a link that is down.
    await waitFor(() => {
      expect(visibleText(openSignalCard(trigger))).toMatch(/last known/i);
    });
    expect(visibleText(openSignalCard(trigger))).toMatch(
      /round-trip[\s~]*9\s*s/i,
    );
  });

  it("reports an unarrived contact as unknown rather than trusting the delay frame", async () => {
    const fixture = setupStreamFixture({
      pinnedUt: 2_000,
      suspendFrames: true,
    });
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.catalog", ONE_PROBE);
    });
    const trigger = await screen.findByRole("button", {
      name: /Explorer signal/i,
    });
    act(() => {
      fixture.emit("trackingStation.vessel.v-probe.link", {
        oneWaySeconds: 4.5,
        connected: true,
      });
    });
    act(() => {
      trigger.focus();
    });
    await waitFor(() => {
      expect(visibleText(openSignalCard(trigger))).toMatch(/round-trip/i);
    });
    // `.link`'s own `connected` is the field the freeze makes unreliable, so it is never the source of the Link row, not even as a fallback.
    expect(definitionFor(openSignalCard(trigger), /^Link$/)).toBe("unknown");
  });

  it("has no accessible violations with a delay card open", async () => {
    const fixture = setupStreamFixture({
      suspendFrames: true,
    });
    const container = renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.catalog", ONE_PROBE);
    });
    const trigger = await screen.findByRole("button", {
      name: /Explorer signal/i,
    });
    act(() => {
      fixture.emit("trackingStation.vessel.v-probe.link", {
        oneWaySeconds: 4.5,
        connected: true,
      });
    });
    act(() => {
      trigger.focus();
    });
    // The card is portalled to the body, so it is found through the trigger it describes.
    await waitFor(() => {
      const panel = document.getElementById(
        trigger.getAttribute("aria-describedby") ?? "",
      );
      expect(panel).not.toBeNull();
      expect(visibleText(panel as HTMLElement)).toMatch(
        /round-trip[\s~]*9\s*s/i,
      );
    });
    // Checked apart, since the open card is portalled outside the widget's container.
    await expectNoA11yViolations(container);
    await expectNoA11yViolations(screen.getByRole("tooltip"));
  });

  it("reflects the selected command-source vantage in the header", async () => {
    const fixture = setupStreamFixture({
      pinnedUt: 10,
      suspendFrames: true,
    });
    renderRoster(fixture);
    act(() => {
      fixture.emit("trackingStation.catalog", ALL_LINKED);
      fixture.emit(
        "commandCentre.roster",
        [
          {
            id: "ground:Kerbal Space Center",
            displayName: "KSC",
            active: true,
            isHome: true,
          },
        ],
        { vantage: "ground:Kerbal Space Center" },
      );
    });
    // The header names whose light-time the per-vessel delays ride: the centre the frames are stamped with, since nothing was chosen, resolved to its display name.
    await waitFor(() =>
      expect(screen.getByText(/viewing from:\s*KSC/i)).toBeInTheDocument(),
    );
  });
});
