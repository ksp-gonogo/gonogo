import {
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  createFakeWallClock,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import { act, fireEvent, render, screen } from "@ksp-gonogo/test-utils";
import { ModalProvider } from "@ksp-gonogo/ui";
import { NULL_DISPLAY } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlightOutcomeBanner } from "../components/FlightOutcomeBanner";
import {
  BURNUP_DESTROYED,
  SHIP_CRASH_SPLASHDOWN,
} from "./fixtures/crash-payloads";

// FlightOutcomeBanner reads recovery.*/crash.* straight off the mod-side
// stream: `recovery.lastSummary`/`crash.lastCrash` via the canonical
// `useTelemetry(<topic>)` and the `recovery.hasRecent`/`crash.hasRecent`
// event flags via `useStream`. There is NO legacy "data" `DataSource` in the
// app (it's deleted), so the test drives a real `TelemetryProvider`
// (`TelemetryClient` + `TimelineStore` over a `StubTransport`): mirrors
// `packages/components/src/test/setupStreamFixture.tsx`, hand-rolled here in
// miniature (no shared test-helper package to import from). The sticky
// crash/recovery events emit at the default `validAt: 0`, so pinning the view
// clock at UT 10 makes any emitted event visible; a manual `store.beginFrame()`
// advances the pinned frame synchronously, so the fixture works under the fake
// timers the auto-dismiss assertions need.

function setupOutcomeStream(delaySeconds = 0) {
  const wall = createFakeWallClock();
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => delaySeconds,
  });
  const store = new TimelineStore(clock);
  clock.scrubTo(10);

  function Provider({ children }: { children: ReactNode }) {
    return (
      <ModalProvider>
        <TelemetryProvider client={client} store={store}>
          {children}
        </TelemetryProvider>
      </ModalProvider>
    );
  }

  return {
    Provider,
    store,
    clock,
    transport,
    emit: (topic: string, payload: unknown) => transport.emit(topic, payload),
  };
}

// A detail-modal row is a label element beside a value element, and `Unit`
// splits its own output across several spans (magnitude, symbol, spoken word).
// Querying the label and asserting on its parent's text keeps the assertion
// about the number the operator reads rather than about the kit's markup.
function rowFor(label: string | RegExp): HTMLElement {
  const cell = screen.getByText(label);
  const row = cell.parentElement;
  if (!row) throw new Error(`no row around ${String(label)}`);
  return row;
}

describe("FlightOutcomeBanner", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires the crash banner when crash.lastCrash arrives after mount", () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    // Pre-crash: nothing on screen.
    expect(screen.queryByText(/VESSEL DESTROYED/)).toBeNull();

    // Crash data arrives: banner should pop. Real recorded Ship-crash payload.
    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", SHIP_CRASH_SPLASHDOWN);
      fixture.store.beginFrame();
    });

    expect(screen.getByText(/VESSEL DESTROYED/)).toBeInTheDocument();
    expect(screen.getByText("career-orbital-test")).toBeInTheDocument();
  });

  it("does not announce a crash that is read back from before the view's time", () => {
    const fixture = setupOutcomeStream();
    fixture.clock.scrubTo(SHIP_CRASH_SPLASHDOWN.ut + 3600);

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", SHIP_CRASH_SPLASHDOWN);
      fixture.store.beginFrame();
    });

    expect(screen.queryByText(/VESSEL DESTROYED/)).toBeNull();
  });

  it("announces a crash after a revert even though an earlier recovery carries a later UT", () => {
    const fixture = setupOutcomeStream();
    fixture.clock.scrubTo(9005);

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("recovery.hasRecent", { recent: true });
      fixture.emit("recovery.lastSummary", {
        capturedAtUT: 9000,
        vesselName: "Recovered Before The Revert",
        recoveryLocation: "KSC",
        recoveryFactor: "100 %",
        scienceBreakdown: [],
        partBreakdown: [],
        resourceBreakdown: [],
        crewBreakdown: [],
      });
      fixture.store.beginFrame();
    });
    expect(screen.getByText(/VESSEL RECOVERED/)).toBeInTheDocument();

    // A revert puts the flight clock back before the recovery.
    act(() => {
      fixture.clock.scrubTo(4005);
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", { ...SHIP_CRASH_SPLASHDOWN, ut: 4000 });
      fixture.store.beginFrame();
    });

    expect(screen.getByText(/VESSEL DESTROYED/)).toBeInTheDocument();
  });

  it("announces a crash that happened moments before the view's time", () => {
    const fixture = setupOutcomeStream();
    fixture.clock.scrubTo(SHIP_CRASH_SPLASHDOWN.ut + 5);

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", SHIP_CRASH_SPLASHDOWN);
      fixture.store.beginFrame();
    });

    expect(screen.getByText(/VESSEL DESTROYED/)).toBeInTheDocument();
  });

  it("announces a crash that reaches the view moments after it happened under a long signal delay", () => {
    const fixture = setupOutcomeStream(300);
    fixture.clock.scrubTo(SHIP_CRASH_SPLASHDOWN.ut + 5);
    // The craft's present runs one signal delay ahead of what the view shows.
    vi.spyOn(fixture.clock, "utNowEstimate").mockReturnValue(
      SHIP_CRASH_SPLASHDOWN.ut + 305,
    );

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", SHIP_CRASH_SPLASHDOWN);
      fixture.store.beginFrame();
    });

    expect(screen.getByText(/VESSEL DESTROYED/)).toBeInTheDocument();
  });

  // Real re-entry burn-up (eventKind "Destroyed"): fires no onCrash in KSP, so
  // the onVesselWillDestroy detector is what records it. The banner must surface
  // it like any other crash.
  it("fires the crash banner for a re-entry burn-up (eventKind Destroyed)", () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", BURNUP_DESTROYED);
      fixture.store.beginFrame();
    });

    expect(screen.getByText(/VESSEL DESTROYED/)).toBeInTheDocument();
    expect(screen.getByText("Perf Test 1")).toBeInTheDocument();
  });

  // Debris is filtered at the source (the fork), never by name in the banner.
  // Guard against anyone re-introducing name-based filtering here: a real
  // vessel the operator named "... Debris" must still fire.
  it("fires for a crash whose vessel name ends in Debris", () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", {
        ut: 9100,
        vesselName: "Project Debris",
        vesselType: "Ship",
        body: "Kerbin",
        situation: "FLYING",
        what: "Kerbin^N",
        partsLost: [{ partName: "mk1pod.v2" }],
        kerbalsKilled: [],
        crewAboard: [],
        flightStats: {
          highestAltitude: 0,
          highestSpeed: 0,
          highestGee: 0,
          groundDistance: 0,
        },
      });
      fixture.store.beginFrame();
    });

    expect(screen.getByText(/VESSEL DESTROYED/)).toBeInTheDocument();
    expect(screen.getByText("Project Debris")).toBeInTheDocument();
    // A count of what was lost is a count, never a negative number of parts.
    expect(screen.getByText("1 part lost")).toBeInTheDocument();
    expect(screen.queryByText(/-1/)).toBeNull();
  });

  it("fires the recovery banner when recovery.lastSummary arrives", () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("recovery.hasRecent", { recent: true });
      fixture.emit("recovery.lastSummary", {
        capturedAtUT: 2000,
        vesselName: "Untitled",
        recoveryLocation: "LaunchPad",
        recoveryFactor: "100 %",
        scienceEarned: 0,
        totalScience: 5011,
        fundsEarned: 1035,
        totalFunds: 289848,
        reputationEarned: 0,
        totalReputation: 976,
        displayReputation: false,
        scienceBreakdown: [],
        partBreakdown: [],
        resourceBreakdown: [],
        crewBreakdown: [],
      });
      fixture.store.beginFrame();
    });

    expect(screen.getByText(/VESSEL RECOVERED/)).toBeInTheDocument();
    expect(screen.getByText("Untitled")).toBeInTheDocument();
  });

  it("says a save that awards nothing awards nothing, rather than showing zero funds and science", async () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("recovery.hasRecent", { recent: true });
      fixture.emit("recovery.lastSummary", {
        capturedAtUT: 2000,
        vesselName: "Dart 1",
        recoveryLocation: "KSC",
        recoveryFactor: "",
        scienceEarned: null,
        totalScience: null,
        fundsEarned: null,
        totalFunds: null,
        reputationEarned: 0,
        totalReputation: 0,
        displayReputation: false,
        scienceBreakdown: [],
        partBreakdown: [
          {
            partName: "fuelTank",
            partTitle: "FL-T400 Fuel Tank",
            count: 2,
            partValue: null,
            resourcesValue: null,
            totalValue: null,
          },
        ],
        resourceBreakdown: [],
        crewBreakdown: [],
      });
      fixture.store.beginFrame();
    });

    expect(screen.getByText(/VESSEL RECOVERED/)).toBeInTheDocument();
    expect(screen.getByText(/awards no funds or science/i)).toBeInTheDocument();

    await act(async () => {
      screen.getByRole("button").click();
    });

    expect(rowFor(/FL-T400 Fuel Tank/)).toHaveTextContent("×2");
    expect(
      screen.getAllByText(/awards no funds or science/i).length,
    ).toBeGreaterThan(0);
  });

  it("lists the science that came home in a save that awards none, with its data", async () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("recovery.hasRecent", { recent: true });
      fixture.emit("recovery.lastSummary", {
        capturedAtUT: 2000,
        vesselName: "Mun Lander R",
        recoveryLocation: "LaunchPad",
        recoveryFactor: "",
        scienceEarned: null,
        totalScience: null,
        fundsEarned: null,
        totalFunds: null,
        displayReputation: false,
        scienceBreakdown: [
          {
            subjectId: "crewReport@MunSrfLanded",
            subjectTitle: "Crew Report from the Mun",
            dataGathered: 30,
            scienceAmount: null,
          },
        ],
        partBreakdown: [],
        resourceBreakdown: [],
        crewBreakdown: [],
      });
      fixture.store.beginFrame();
    });

    await act(async () => {
      screen.getByRole("button").click();
    });

    const row = rowFor(/Crew Report from the Mun/);
    expect(row).toHaveTextContent("30");
    expect(row).not.toHaveTextContent("+");
  });

  it("names what else a recovery paid, apart from the craft's own value", async () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("recovery.hasRecent", { recent: true });
      fixture.emit("recovery.lastSummary", {
        capturedAtUT: 2000,
        vesselName: "Hop 3",
        recoveryLocation: "5.6Km from KSC",
        recoveryFactor: "97.7% ",
        scienceEarned: 33,
        totalScience: 89,
        fundsEarned: 3960.44,
        totalFunds: 215347.99,
        displayReputation: true,
        reputationEarned: 0,
        totalReputation: 42,
        scienceBreakdown: [],
        partBreakdown: [],
        resourceBreakdown: [],
        crewBreakdown: [],
        awards: [
          {
            title: "Recovery from suborbit",
            fundsEarned: 4800,
            reputationEarned: 1,
            scienceEarned: null,
          },
        ],
      });
      fixture.store.beginFrame();
    });

    await act(async () => {
      screen.getByRole("button").click();
    });

    const row = rowFor(/Recovery from suborbit/);
    expect(row).toHaveTextContent("4,800");
    expect(row).toHaveTextContent("+1");
  });

  // Every quantity on both payloads is a `Value` by the time the banner reads
  // it, wrapped on decode from the generated unit maps.
  // A reader that tests `typeof v === "number"` therefore sees an object and
  // substitutes zero, so the banner reported every recovery as a total loss.
  it("renders the earnings a recovery actually paid, not zeros", () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("recovery.hasRecent", { recent: true });
      fixture.emit("recovery.lastSummary", {
        capturedAtUT: 2000,
        vesselName: "Kerbal I",
        recoveryLocation: "KSC",
        recoveryFactor: "100 %",
        scienceEarned: 12.5,
        totalScience: 5011,
        fundsEarned: 1035,
        totalFunds: 289848,
        reputationEarned: 7.5,
        totalReputation: 976,
        displayReputation: true,
        scienceBreakdown: [],
        partBreakdown: [],
        resourceBreakdown: [],
        crewBreakdown: [],
      });
      fixture.store.beginFrame();
    });

    const banner = screen.getByRole("button");
    expect(banner).toHaveTextContent("1,035");
    expect(banner).toHaveTextContent("12.5");
    expect(banner).toHaveTextContent("7.5");
  });

  // The breakdown modal reads the same payload one level down, and the unit
  // maps follow into the entry shapes.
  // Part `count` was the nastiest of them: `num(x.count) || 1` turned a group
  // of eight into "×1", with nothing to show the reader anything was dropped.
  it("renders the recovery breakdown rows with their real numbers", async () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("recovery.hasRecent", { recent: true });
      fixture.emit("recovery.lastSummary", {
        capturedAtUT: 2000,
        vesselName: "Kerbal I",
        recoveryLocation: "KSC",
        recoveryFactor: "100 %",
        scienceEarned: 12.5,
        totalScience: 5011,
        fundsEarned: 1035,
        totalFunds: 289848,
        reputationEarned: 0,
        totalReputation: 976,
        displayReputation: false,
        scienceBreakdown: [
          {
            subjectId: "crewReport@KerbinSrfLandedLaunchPad",
            subjectTitle: "Crew Report from the Launch Pad",
            dataGathered: 8,
            scienceAmount: 4.5,
          },
        ],
        partBreakdown: [
          {
            partName: "solidBooster",
            partTitle: "RT-10 Hammer",
            count: 8,
            partValue: 3200,
            resourcesValue: 90,
            totalValue: 3290,
          },
        ],
        resourceBreakdown: [],
        crewBreakdown: [],
      });
      fixture.store.beginFrame();
    });

    await act(async () => {
      screen.getByRole("button").click();
    });

    expect(rowFor(/RT-10 Hammer/)).toHaveTextContent("×8");
    expect(rowFor(/RT-10 Hammer/)).toHaveTextContent("3,290");
    expect(rowFor(/Crew Report from the Launch Pad/)).toHaveTextContent("4.5");
  });

  // Both UTs read 0 under the same substitution, so `crash.ut > recovery.ut`
  // was `0 > 0` and a flight that ended in a crater announced a recovery.
  // This is the sticky-outcome case: an earlier recovery is still on the
  // topic when the crash lands.
  it("picks the crash when it is newer than the sticky recovery", () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("recovery.hasRecent", { recent: true });
      fixture.emit("recovery.lastSummary", {
        capturedAtUT: 1000,
        vesselName: "Recovered Earlier",
        recoveryLocation: "KSC",
        recoveryFactor: "100 %",
        scienceEarned: 0,
        totalScience: 0,
        fundsEarned: 0,
        totalFunds: 0,
        reputationEarned: 0,
        totalReputation: 0,
        displayReputation: false,
        scienceBreakdown: [],
        partBreakdown: [],
        resourceBreakdown: [],
        crewBreakdown: [],
      });
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", {
        ut: 9000,
        vesselName: "Crashed Later",
        vesselType: "Ship",
        body: "Kerbin",
        situation: "FLYING",
        what: "Kerbin",
        partsLost: [{ partName: "mk1pod.v2" }],
        kerbalsKilled: [],
        crewAboard: [],
        flightStats: {
          highestAltitude: 12400,
          highestSpeed: 620,
          highestGee: 4.2,
          groundDistance: 3100,
        },
      });
      fixture.store.beginFrame();
    });

    expect(screen.getByText(/VESSEL DESTROYED/)).toBeInTheDocument();
    expect(screen.getByText("Crashed Later")).toBeInTheDocument();
    expect(screen.queryByText(/VESSEL RECOVERED/)).toBeNull();
  });

  // The crash modal's flight statistics come off `flightStats`, wrapped by the same walk one level down.
  it("renders the crash flight statistics rather than zeros", async () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", {
        ut: 9000,
        vesselName: "Crashed Later",
        vesselType: "Ship",
        body: "Kerbin",
        situation: "FLYING",
        what: "Kerbin",
        partsLost: [{ partName: "mk1pod.v2" }],
        kerbalsKilled: [],
        crewAboard: [],
        flightStats: {
          highestAltitude: 12400,
          highestSpeed: 620,
          highestGee: 4.2,
          groundDistance: 3100,
        },
      });
      fixture.store.beginFrame();
    });

    await act(async () => {
      screen.getByRole("button").click();
    });

    expect(rowFor("Highest altitude")).toHaveTextContent("12.4");
    expect(rowFor("Highest speed")).toHaveTextContent("620");
    expect(rowFor("Highest G")).toHaveTextContent("4.20");
    expect(rowFor("Ground distance")).toHaveTextContent("3.1");
  });

  it("lists the crash's event log, detector and distance figures in its detail", async () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", SHIP_CRASH_SPLASHDOWN);
      fixture.store.beginFrame();
    });

    await act(async () => {
      screen.getByRole("button").click();
    });

    expect(screen.getByText(/CrashSplashdown/)).toBeInTheDocument();
    expect(screen.getByText(/Flight log \(3\)/)).toBeInTheDocument();
    expect(screen.getByText("[00:00:00]: Liftoff!!")).toBeInTheDocument();
    expect(rowFor("Total distance")).toHaveTextContent("7.4 km");
    expect(rowFor("Highest speed over land")).toHaveTextContent("290");
    expect(rowFor("Lift-off")).toHaveTextContent("Left the pad");
    expect(rowFor("Mission")).toHaveTextContent("Ended");
  });

  // The announce key is `(kind, ut)`, so a UT that always read 0 made every
  // crash look like the one already announced.
  // After the first, no crash banner ever fired again; the dedupe below is
  // only meaningful if a genuinely different UT still gets through.
  it("fires again for a second crash at a different UT", () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    const crash = (ut: number, vesselName: string) => ({
      ut,
      vesselName,
      vesselType: "Ship",
      body: "Kerbin",
      situation: "FLYING",
      what: "Kerbin",
      partsLost: [],
      kerbalsKilled: [],
      crewAboard: [],
      flightStats: {
        highestAltitude: 100,
        highestSpeed: 50,
        highestGee: 1,
        groundDistance: 0,
      },
    });

    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", crash(4000, "First Loss"));
      fixture.store.beginFrame();
    });
    expect(screen.getByText("First Loss")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(11_000);
    });
    expect(screen.queryByText("First Loss")).toBeNull();

    act(() => {
      fixture.emit("crash.lastCrash", crash(7000, "Second Loss"));
      fixture.store.beginFrame();
    });
    expect(screen.getByText("Second Loss")).toBeInTheDocument();
  });

  // A field the producer never sent is not a measurement of zero. The banner
  // says so rather than reporting a payout nobody received.
  it("says a missing quantity is unknown rather than reporting zero", () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    act(() => {
      fixture.emit("recovery.hasRecent", { recent: true });
      fixture.emit("recovery.lastSummary", {
        capturedAtUT: 2000,
        vesselName: "Partial Report",
        recoveryLocation: "KSC",
        recoveryFactor: "100 %",
        // fundsEarned deliberately absent.
        scienceEarned: 3,
        totalScience: 10,
        totalFunds: 100,
        reputationEarned: 0,
        totalReputation: 0,
        displayReputation: false,
        scienceBreakdown: [],
        partBreakdown: [],
        resourceBreakdown: [],
        crewBreakdown: [],
      });
      fixture.store.beginFrame();
    });

    const banner = screen.getByRole("button");
    expect(banner).toHaveTextContent(NULL_DISPLAY);
    expect(banner).not.toHaveTextContent("+0");
  });

  it("does not re-fire when the same crash UT arrives again", () => {
    const fixture = setupOutcomeStream();

    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );

    const crash = {
      ut: 5000,
      vesselName: "Reusable",
      body: "Kerbin",
      situation: "LANDED",
      what: "ground",
      partsLost: [],
      kerbalsKilled: [],
      crewAboard: [],
      flightStats: {
        highestAltitude: 0,
        highestSpeed: 0,
        highestGee: 0,
        groundDistance: 0,
      },
    };
    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", crash);
      fixture.store.beginFrame();
    });
    expect(screen.getByText("Reusable")).toBeInTheDocument();

    // Bounce the visible window so the banner closes.
    act(() => {
      vi.advanceTimersByTime(11_000);
    });
    expect(screen.queryByText("Reusable")).toBeNull();

    // Re-emit with the SAME ut: idempotent, no banner.
    act(() => {
      fixture.emit("crash.lastCrash", crash);
      fixture.store.beginFrame();
    });
    expect(screen.queryByText("Reusable")).toBeNull();
  });
});

describe("FlightOutcomeBanner closing the game's Flight Results", () => {
  beforeEach(() => {
    sessionStorage.clear();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const CLOSE_RESULTS = "ksp.closeFlightResults";

  function closeResultsSent(fixture: ReturnType<typeof setupOutcomeStream>) {
    return fixture.transport.sentCommands.filter(
      (c) => c.command === CLOSE_RESULTS,
    );
  }

  async function openCrashReport() {
    const fixture = setupOutcomeStream();
    const view = render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", SHIP_CRASH_SPLASHDOWN);
      fixture.store.beginFrame();
    });
    await act(async () => {
      screen.getByRole("button").click();
    });
    return { fixture, view };
  }

  it("sends nothing while the crash report is open", async () => {
    const { fixture } = await openCrashReport();

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(closeResultsSent(fixture)).toHaveLength(0);
  });

  it("sends it once when the operator closes the crash report with its Close button", async () => {
    const { fixture } = await openCrashReport();

    await act(async () => {
      screen.getByRole("button", { name: "Close" }).click();
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(closeResultsSent(fixture)).toHaveLength(1);
  });

  it("sends it when the operator closes the crash report with Escape", async () => {
    const { fixture } = await openCrashReport();

    await act(async () => {
      fireEvent.keyDown(document, { key: "Escape" });
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(closeResultsSent(fixture)).toHaveLength(1);
  });

  it("sends nothing when the screen is torn down with the crash report open", async () => {
    const { fixture, view } = await openCrashReport();

    view.unmount();
    await act(async () => {});

    expect(closeResultsSent(fixture)).toHaveLength(0);
  });

  it("sends nothing for a banner nobody tapped", async () => {
    const fixture = setupOutcomeStream();
    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", SHIP_CRASH_SPLASHDOWN);
      fixture.store.beginFrame();
    });
    await act(async () => {
      vi.advanceTimersByTime(11_000);
    });

    expect(screen.queryByText(/VESSEL DESTROYED/)).toBeNull();
    expect(closeResultsSent(fixture)).toHaveLength(0);
  });

  it("leaves a recovery report's close alone", async () => {
    const fixture = setupOutcomeStream();
    render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emit("recovery.hasRecent", { recent: true });
      fixture.emit("recovery.lastSummary", {
        capturedAtUT: 2000,
        vesselName: "Untitled",
        recoveryLocation: "LaunchPad",
        recoveryFactor: "100 %",
        scienceEarned: 0,
        totalScience: 5011,
        fundsEarned: 1035,
        totalFunds: 289848,
        reputationEarned: 0,
        totalReputation: 976,
        displayReputation: false,
        scienceBreakdown: [],
        partBreakdown: [],
        resourceBreakdown: [],
        crewBreakdown: [],
      });
      fixture.store.beginFrame();
    });
    await act(async () => {
      screen.getByRole("button").click();
    });
    await act(async () => {
      screen.getByRole("button", { name: "Close" }).click();
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(closeResultsSent(fixture)).toHaveLength(0);
  });
});

describe("FlightOutcomeBanner accessibility", () => {
  async function showCrash() {
    const fixture = setupOutcomeStream();
    const view = render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );
    await act(async () => {
      fixture.emit("crash.hasRecent", { recent: true });
      fixture.emit("crash.lastCrash", SHIP_CRASH_SPLASHDOWN);
      fixture.store.beginFrame();
    });
    return view;
  }

  it("is a named button with the announcement in a separate polite live region", async () => {
    const { container } = await showCrash();

    const button = screen.getByRole("button", {
      name: "Vessel destroyed: career-orbital-test. Open breakdown",
    });
    expect(button).not.toHaveAttribute("role");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Vessel destroyed: career-orbital-test",
    );
    expect(screen.getByRole("status")).toHaveAttribute("aria-live", "polite");
    expect(button).not.toContainElement(screen.getByRole("status"));

    await expectNoA11yViolations(container);
  });

  it("keeps an empty live region mounted before any outcome", async () => {
    const fixture = setupOutcomeStream();
    const { container } = render(
      <fixture.Provider>
        <FlightOutcomeBanner />
      </fixture.Provider>,
    );
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    await expectNoA11yViolations(container);
  });
});
