import { planningFrames, ScreenProvider, useTelemetry } from "@ksp-gonogo/core";
import {
  buildModeLayer,
  TelemetryClient,
  TelemetryProvider,
  TimelineStore,
  useStream,
  ViewClock,
} from "@ksp-gonogo/sitrep-client";
import {
  CommsDelaySource,
  isWorldTopic,
  Situation,
  type VesselOrbit,
  value,
  ZERO_DELAY_DEAD_ZONE_SECONDS,
} from "@ksp-gonogo/sitrep-sdk";
import { TelemetryOverlayProvider } from "@ksp-gonogo/sitrep-sdk/spine";
import {
  createFakeWallClock,
  makeMeta,
  StubTransport,
} from "@ksp-gonogo/sitrep-sdk/testing";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@ksp-gonogo/test-utils";
import { NULL_DISPLAY, Unit } from "@ksp-gonogo/ui-kit";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { Profiler, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeerClientProvider } from "../peer/PeerClientContext";
import { PeerClientService } from "../peer/PeerClientService";
import { peerHostService } from "../peer/PeerHostService";
import { MissionBanner } from "./MissionBanner";

const KSC = "ground:Kerbal Space Center";

/**
 * Mounts a real `TelemetryProvider` (`TelemetryClient` + `TimelineStore`
 * over a `StubTransport`) around a genuine, live `ViewClock`, the same
 * shape `__tests__/flight-outcome-banner.test.tsx` uses. Feeding the clock
 * directly via `clock.observeSample(validAt, deliveredAt)`: the exact call
 * `TimelineStore.ingest` makes on every sample, for every topic, regardless
 * of who's listening, is the correct low-level equivalent of "a UT-bearing
 * sample landed on the wire", without inventing an unrelated fake topic
 * just to route one through. `emitRoster` carries `commandCentre.roster`
 * for `VantageControl` to subscribe to.
 */
function setupTelemetryStream() {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock();
  const store = new TimelineStore(clock);

  function Provider({ children }: { children: ReactNode }) {
    return (
      <TelemetryProvider client={client} store={store}>
        {children}
      </TelemetryProvider>
    );
  }

  return {
    advanceTo: (ut: number) => clock.observeSample(ut, ut),
    emitIdentity: (identity: unknown) =>
      transport.emit("vessel.identity", identity),
    emitActive: (active: unknown) => transport.emit("ksp.activeVessel", active),
    emitDelay: (delay: unknown) => transport.emit("comms.delay", delay),
    emitEvaCrew: (crew: unknown) => transport.emit("eva.crew", crew),
    emitRoster: (roster: unknown) =>
      transport.emit("commandCentre.roster", roster, { vantage: KSC }),
    Provider,
  };
}

const MULTI_ROSTER = [
  {
    id: KSC,
    displayName: "KSC",
    kind: "GroundStation",
    active: true,
    isHome: true,
  },
  {
    id: "ground:gs1",
    displayName: "Ground Station 1",
    kind: "GroundStation",
    active: true,
    isHome: false,
  },
];

describe("MissionBanner", () => {
  it("shows the vantage control and an em dash for the time before any sample lands", () => {
    const fixture = setupTelemetryStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );

    expect(
      screen.getByRole("button", { name: "Command centre vantage: Unknown" }),
    ).toBeInTheDocument();
    expect(screen.getByText(NULL_DISPLAY)).toBeInTheDocument();
  });

  it("shows a Y# D# in-game time once a sample lands, and updates live as UT advances", async () => {
    const fixture = setupTelemetryStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );

    // formatKspDate(98_557) === "Y1 D5 03:22:37" (see ui-kit's own fixture).
    fixture.advanceTo(98_557);
    await waitFor(() => {
      expect(screen.getByText("Y1 D5 03:22:37")).toBeInTheDocument();
    });

    // formatKspDate(20_560_520) === "Y3 D100 05:15:20".
    fixture.advanceTo(20_560_520);
    await waitFor(() => {
      expect(screen.getByText("Y3 D100 05:15:20")).toBeInTheDocument();
    });
    expect(screen.queryByText("Y1 D5 03:22:37")).toBeNull();
  });

  it("renders once per second the date shows, not once per frame", () => {
    const wall = createFakeWallClock();
    const clock = new ViewClock({ nowWall: wall.now });
    const store = new TimelineStore(clock);
    const client = new TelemetryClient(new StubTransport());
    let commits = 0;
    render(
      <TelemetryProvider client={client} store={store}>
        <Profiler
          id="banner"
          onRender={() => {
            commits += 1;
          }}
        >
          <MissionBanner />
        </Profiler>
      </TelemetryProvider>,
    );
    clock.suspendFrames();
    // Samples reach UT 1000 while the view sits at UT 0, so the view runs with the wall clock.
    act(() => {
      clock.observeSample(1000, 0);
      clock.emitFrame();
    });
    const before = commits;

    // 64 frames a second rather than 60, so two seconds of them sum to exactly 2.
    const perSecond = 64;
    const frames = 2 * perSecond;
    for (let i = 0; i < frames; i++) {
      wall.advanceBy(1 / perSecond);
      act(() => {
        clock.emitFrame();
      });
    }

    expect(screen.getByText("Y1 D1 00:00:02")).toBeInTheDocument();
    expect(commits - before).toBeLessThanOrEqual(frames / perSecond + 1);
  });

  it("names the active vessel beside the command centre, and nothing before it is known", async () => {
    const fixture = setupTelemetryStream();
    const { container } = render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    expect(screen.queryByText("Vessel")).toBeNull();

    act(() => {
      fixture.emitActive({ vesselId: "v1", name: "Kerbal X" });
    });

    expect(await screen.findByText("Kerbal X")).toBeInTheDocument();
    expect(screen.getByText("Vessel")).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });

  it("names a craft with no link as soon as it is the active one, and not the previous craft", async () => {
    const fixture = setupTelemetryStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emitActive({ vesselId: "mk1", name: "MkI" });
      fixture.emitIdentity({
        vesselId: "mk1",
        name: "MkI",
        meta: { source: "vessel:mk1" },
      });
    });
    expect(await screen.findByText("MkI")).toBeInTheDocument();

    // The probe has no link, so no identity of its own arrives: the newest one is still MkI's.
    act(() => {
      fixture.emitActive({ vesselId: "probe", name: "Mun Probe" });
    });
    expect(await screen.findByText("Mun Probe")).toBeInTheDocument();
    expect(screen.queryByText("MkI")).toBeNull();
  });

  it("names every kerbal outside within physics range, and drops the one the vessel field already names", async () => {
    const fixture = setupTelemetryStream();
    const { container } = render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emitIdentity({
        vesselId: "pod",
        name: "Kerbal X",
        meta: { source: "vessel:pod" },
      });
      fixture.emitEvaCrew({
        count: 2,
        kerbals: [
          {
            kerbalVesselId: "k1",
            parentVesselId: "pod",
            name: "Jebediah Kerman",
          },
          { kerbalVesselId: "k2", parentVesselId: "pod", name: "Bob Kerman" },
        ],
      });
    });

    expect(
      await screen.findByText("Jebediah Kerman, Bob Kerman"),
    ).toBeInTheDocument();
    expect(screen.getByText("EVA")).toBeInTheDocument();

    act(() => {
      fixture.emitIdentity({
        vesselId: "k1",
        name: "Jebediah Kerman",
        meta: { source: "vessel:k1" },
      });
    });
    expect(await screen.findByText("Bob Kerman")).toBeInTheDocument();
    expect(screen.queryByText("Jebediah Kerman, Bob Kerman")).toBeNull();

    act(() => {
      fixture.emitEvaCrew({ count: 0, kerbals: [] });
    });
    await waitFor(() => expect(screen.queryByText("EVA")).toBeNull());
    await expectNoA11yViolations(container);
  });

  it("leaves out a kerbal that is not loaded but keeps one who left another craft in physics range", async () => {
    const fixture = setupTelemetryStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emitEvaCrew({
        count: 3,
        kerbals: [
          {
            kerbalVesselId: "k1",
            parentVesselId: "pod",
            name: "Jebediah Kerman",
            loaded: true,
          },
          {
            kerbalVesselId: "k2",
            parentVesselId: "other-craft",
            name: "Bob Kerman",
            loaded: true,
          },
          {
            kerbalVesselId: "k3",
            parentVesselId: "other-craft",
            name: "Wernher Kerman",
            loaded: false,
          },
        ],
      });
    });

    expect(
      await screen.findByText("Jebediah Kerman, Bob Kerman"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Wernher/)).toBeNull();
  });

  it("shows no vessel field for an empty name", async () => {
    const fixture = setupTelemetryStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emitActive({ vesselId: "v1", name: "" });
    });
    // The statement is the first sample, so the view clock starts and the date replaces the dash a frame later.
    await screen.findByText(/^Y\d+ D\d+ /);
    expect(screen.queryByText("Vessel")).toBeNull();
  });

  it("exposes the banner as a single labelled group, not a live region", () => {
    const fixture = setupTelemetryStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );

    const banner = screen.getByRole("group", { name: "Mission status" });
    expect(banner.getAttribute("aria-live")).toBeNull();
    expect(banner.getAttribute("role")).not.toBe("status");
  });

  it("marks KSC as home and keeps the dropdown affordance even with only one active centre", async () => {
    const fixture = setupTelemetryStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emitRoster([
        {
          id: KSC,
          displayName: "KSC",
          kind: "GroundStation",
          active: true,
          isHome: true,
        },
      ]);
    });

    const trigger = await screen.findByRole("button", {
      name: "Command centre vantage: KSC (home)",
    });
    expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("Home")).toBeInTheDocument();

    // Still opens, with the one centre offered.
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });

  it("lists every active centre and re-points the vantage on selection", async () => {
    const fixture = setupTelemetryStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emitRoster(MULTI_ROSTER);
    });

    const trigger = await screen.findByRole("button", {
      name: "Command centre vantage: KSC (home)",
    });
    fireEvent.click(trigger);

    const listbox = screen.getByRole("listbox");
    const options = within(listbox).getAllByRole("option");
    expect(options).toHaveLength(2);
    // Home marking sits on KSC's option, not Ground Station 1's.
    const kscOption = within(listbox)
      .getByText("KSC")
      .closest('[role="option"]');
    const gs1Option = within(listbox)
      .getByText("Ground Station 1")
      .closest('[role="option"]');
    expect(kscOption?.textContent).toContain("Home");
    expect(gs1Option?.textContent).not.toContain("Home");

    fireEvent.pointerDown(within(listbox).getByText("Ground Station 1"));

    // Closed, and the trigger now reflects the new vantage without the home marker.
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(
      await screen.findByRole("button", {
        name: "Command centre vantage: Ground Station 1",
      }),
    ).toBeInTheDocument();
  });

  it("has no accessible violations closed or open", async () => {
    const fixture = setupTelemetryStream();
    const { container } = render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.emitRoster(MULTI_ROSTER);
    });
    const trigger = await screen.findByRole("button", {
      name: "Command centre vantage: KSC (home)",
    });
    await expectNoA11yViolations(container);

    fireEvent.click(trigger);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    await expectNoA11yViolations(container);
  });
});

const GS1 = "ground:gs1";
const CRAFT = "vessel:abc-123";

/**
 * A provider handed no `store`, so it builds the production one and feeds its
 * `DelayAuthority` from `comms.delay`: the header's delay has to come from that
 * authority, and a fixture store would own a clock delay nothing else computes.
 *
 * Its clock reads a fake wall clock, so the view time moves only when a sample
 * lands rather than with the real one between them.
 */
function setupDelayedStream() {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const wall = createFakeWallClock();

  function Provider({ children }: { children: ReactNode }) {
    return (
      <TelemetryProvider
        client={client}
        viewClockOptions={{ nowWall: wall.now }}
      >
        {children}
      </TelemetryProvider>
    );
  }

  const emit = (
    topic: string,
    payload: unknown,
    vantage: string,
    validAt = 0,
    deliveredAt = validAt,
  ) =>
    act(() => {
      transport.emit(topic, payload, { vantage, validAt, deliveredAt });
    });

  /**
   * The link as the mod publishes it, every tick rather than once: a sample at
   * `ut` and another two light-times later, so the view clock's confirmed edge
   * sits between them and the reading is current rather than held.
   */
  const linkAt = (
    connected: boolean,
    ut: number,
    seconds: number,
    vantage: string,
  ) => {
    emit("comms.link", { connected }, vantage, ut);
    emit("comms.link", { connected }, vantage, ut + 2 * seconds);
  };

  return {
    client,
    transport,
    wall,
    Provider,
    emit,
    linkAt,
    /**
     * A craft in flight, observed from `vantage`, at `seconds` from home, as of
     * `ut`.
     *
     * The link is published only once the delay field is on screen: a
     * `StubTransport` emit is subscription-gated, and the field that reads
     * `comms.link` mounts on the frame after the scene says Flight.
     */
    flyAt: async (seconds: number, vantage = KSC, ut = 0) => {
      emit("commandCentre.roster", MULTI_ROSTER, vantage, ut);
      emit("spaceCenter.scene", { scene: "Flight" }, vantage, ut);
      // Found before the figure is sent, because a figure of zero takes the field away.
      await screen.findByText("Delay");
      emit(
        "comms.delay",
        { oneWaySeconds: seconds, source: CommsDelaySource.SignalDelay },
        vantage,
        ut,
      );
      linkAt(true, ut, seconds, vantage);
    },
  };
}

/** Holds the act scope open across the frames the view clock takes to deliver the last emit. */
const settleFrames = () =>
  act(async () => {
    for (let i = 0; i < 3; i++)
      await new Promise((r) => requestAnimationFrame(r));
  });

/** The value beside the header's delay caption, or null when there is none. */
function delayValue(): HTMLElement | null {
  return (screen.queryByText("Delay")?.nextElementSibling ??
    null) as HTMLElement | null;
}

/** What `<Unit>` itself draws for `seconds` to the nearest whole second, which is how the header reads a delay of a second or more. */
function unitMarkup(seconds: number): string {
  const whole = seconds < 1 ? seconds : Math.round(seconds);
  const { container, unmount } = render(<Unit value={value("s", whole)} />);
  const html = container.innerHTML;
  unmount();
  return html;
}

/** The UT of the `vessel.orbit` sample the store is reading, once there is one. */
function SubjectSample() {
  const reading = useStream<VesselOrbit>("vessel.orbit");
  return reading.state === "observed" ? (
    <span>subject sample at UT {reading.atUt.magnitude}</span>
  ) : null;
}

/** The link report the header is reading, once there is one. */
function LinkReport() {
  const link = useTelemetry("comms.link");
  return link.state === "observed" ? (
    <span>link {link.value.connected ? "up" : "down"}</span>
  ) : null;
}

describe("MissionBanner signal delay", () => {
  it("rounds a delay to the nearest second and does not truncate it", async () => {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    await fixture.flyAt(3.9997);

    await waitFor(() => expect(delayValue()?.textContent).toMatch(/\b4\s*s$/));
    await settleFrames();
  });

  it("shows nothing when there is no active vessel", async () => {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    fixture.emit("commandCentre.roster", MULTI_ROSTER, KSC);
    fixture.emit("spaceCenter.scene", { scene: "SpaceCenter" }, KSC);
    fixture.emit(
      "comms.delay",
      { oneWaySeconds: 187.4, source: CommsDelaySource.SignalDelay },
      KSC,
    );
    fixture.emit("comms.link", { connected: true }, KSC);

    await screen.findByRole("button", {
      name: "Command centre vantage: KSC (home)",
    });
    await act(async () => {});
    expect(screen.queryByText("Delay")).toBeNull();
    expect(screen.queryByText(/signal delay/i)).toBeNull();
  });

  it("renders the delay from the observing home centre through Unit", async () => {
    const atDelay = unitMarkup(187.4);
    const fixture = setupDelayedStream();
    const { container } = render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    await fixture.flyAt(187.4);

    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atDelay);
    });
    expect(delayValue()?.textContent).toMatch(/^Signal delay/);
    // The strip stays a single labelled group: a delay moving every frame must not announce itself.
    expect(delayValue()?.closest("[aria-live]")).toBeNull();
    expect(delayValue()?.closest('[role="status"]')).toBeNull();
    await expectNoA11yViolations(container);
  });

  it("shows a delay already known while the link's first report is still awaited, and awaits a signal only before that", async () => {
    const atDelay = unitMarkup(187.4);
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    fixture.emit("commandCentre.roster", MULTI_ROSTER, KSC);
    fixture.emit("spaceCenter.scene", { scene: "Flight" }, KSC);
    await screen.findByText("Delay");

    expect(delayValue()?.textContent).toContain("Awaiting first signal");
    expect(delayValue()?.textContent).not.toContain(NULL_DISPLAY);
    expect(delayValue()?.innerHTML).not.toContain(unitMarkup(0));

    fixture.emit(
      "comms.delay",
      { oneWaySeconds: 187.4, source: CommsDelaySource.SignalDelay },
      KSC,
    );
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atDelay);
    });
    expect(delayValue()?.textContent).not.toMatch(/awaiting|disconnected/i);

    fixture.linkAt(true, 0, 187.4, KSC);
    await settleFrames();
    expect(delayValue()?.innerHTML).toContain(atDelay);
    expect(delayValue()?.textContent).not.toContain("Awaiting");
  });

  it("keeps the delay on screen when the craft's link reports stop while the game runs on", async () => {
    const atDelay = unitMarkup(12);
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
        <LinkReport />
      </fixture.Provider>,
    );
    await fixture.flyAt(12);
    await screen.findByText("link up");

    for (let ut = 25; ut <= 300; ut++) {
      fixture.wall.advanceBy(1);
      fixture.emit(
        "comms.delay",
        { oneWaySeconds: 12, source: CommsDelaySource.SignalDelay },
        KSC,
        ut,
      );
    }
    await settleFrames();
    expect(screen.queryByText("link up")).toBeNull();
    expect(delayValue()?.innerHTML).toContain(atDelay);
    expect(delayValue()?.textContent).not.toMatch(
      /awaiting|unknown|disconnected/i,
    );
  });

  it("after a switch, awaits the new craft's own delay rather than quoting the craft left behind's", async () => {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    const delayOf = (craft: string, seconds: number, ut: number) =>
      fixture.emit(
        "comms.delay",
        {
          oneWaySeconds: seconds,
          source: CommsDelaySource.SignalDelay,
          meta: { source: `vessel:${craft}` },
        },
        KSC,
        ut,
      );
    const linkOf = (craft: string, ut: number) =>
      fixture.emit(
        "comms.link",
        { connected: true, meta: { source: `vessel:${craft}` } },
        KSC,
        ut,
      );
    fixture.emit("commandCentre.roster", MULTI_ROSTER, KSC);
    fixture.emit("spaceCenter.scene", { scene: "Flight" }, KSC);
    fixture.emit("ksp.activeVessel", { vesselId: "home", name: "Home" }, KSC);
    delayOf("home", 0.001, 0);
    await screen.findByText("Delay");
    linkOf("home", 0);
    linkOf("home", 1);
    await waitFor(() => {
      expect(delayValue()?.textContent).toContain("1 ms");
    });

    // The new craft's link has already arrived from its own record; its delay is still on its way.
    fixture.emit(
      "ksp.activeVessel",
      { vesselId: "probe", name: "Probe" },
      KSC,
      2,
    );
    linkOf("probe", 2);
    linkOf("probe", 2.5);
    await screen.findByText("Probe");
    await waitFor(() => {
      expect(delayValue()?.textContent).toContain("Awaiting first signal");
    });
    expect(delayValue()?.textContent).not.toContain("1 ms");

    delayOf("probe", 30, 3);
    linkOf("probe", 63);
    await waitFor(() => {
      expect(delayValue()?.textContent).toContain("30");
    });
  });

  it("quotes the new craft's delay from the switch when it is sent with it, and never says a signal is awaited", async () => {
    const atHome = unitMarkup(10);
    const atDelay = unitMarkup(240);
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    const delayOf = (craft: string, seconds: number, ut: number) =>
      fixture.emit(
        "comms.delay",
        {
          oneWaySeconds: seconds,
          source: CommsDelaySource.SignalDelay,
          meta: { source: `vessel:${craft}` },
        },
        KSC,
        ut,
      );
    const linkOf = (craft: string, ut: number) =>
      fixture.emit(
        "comms.link",
        { connected: true, meta: { source: `vessel:${craft}` } },
        KSC,
        ut,
      );
    fixture.emit("commandCentre.roster", MULTI_ROSTER, KSC, 600);
    fixture.emit("spaceCenter.scene", { scene: "Flight" }, KSC, 600);
    fixture.emit(
      "ksp.activeVessel",
      { vesselId: "home", name: "Home" },
      KSC,
      600,
    );
    delayOf("home", 10, 600);
    linkOf("home", 600);
    linkOf("home", 1000);
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atHome);
    });

    const said: string[] = [];
    const watch = new MutationObserver(() => {
      said.push(delayValue()?.textContent ?? "");
    });
    watch.observe(document.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    // The far craft's link arrived from its own record, so it is of a delay ago.
    await act(async () => {
      fixture.emit(
        "ksp.activeVessel",
        { vesselId: "probe", name: "Probe" },
        KSC,
        1000,
      );
      delayOf("probe", 240, 1000);
      fixture.transport.emit(
        "comms.link",
        { connected: true, meta: { source: "vessel:probe" } },
        { vantage: KSC, validAt: 754, deliveredAt: 1000 },
      );
    });
    await screen.findByText("Probe");
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atDelay);
    });
    await settleFrames();
    watch.disconnect();
    expect(said.filter((text) => /awaiting/i.test(text))).toEqual([]);
  });

  describe("when readings of the craft switched to arrive before the game names it", () => {
    const from = (craft: string) => ({ meta: { source: `vessel:${craft}` } });

    async function flyFerry() {
      const fixture = setupDelayedStream();
      render(
        <fixture.Provider>
          <MissionBanner />
        </fixture.Provider>,
      );
      const name = (vesselId: string, vesselName: string, ut: number) =>
        fixture.emit(
          "ksp.activeVessel",
          { vesselId, name: vesselName },
          KSC,
          ut,
        );
      const delayOf = (
        craft: string,
        seconds: number,
        ut: number,
        deliveredAt = ut,
      ) =>
        fixture.emit(
          "comms.delay",
          {
            oneWaySeconds: seconds,
            source: CommsDelaySource.SignalDelay,
            ...from(craft),
          },
          KSC,
          ut,
          deliveredAt,
        );
      const linkOf = (craft: string, ut: number, deliveredAt = ut) =>
        fixture.emit(
          "comms.link",
          { connected: true, ...from(craft) },
          KSC,
          ut,
          deliveredAt,
        );
      const identityOf = (
        vesselId: string,
        vesselName: string,
        ut: number,
        deliveredAt = ut,
      ) =>
        fixture.emit(
          "vessel.identity",
          { vesselId, name: vesselName, ...from(vesselId) },
          KSC,
          ut,
          deliveredAt,
        );
      fixture.emit("commandCentre.roster", MULTI_ROSTER, KSC, 600);
      fixture.emit("spaceCenter.scene", { scene: "Flight" }, KSC, 600);
      name("ferry", "Ferry", 600);
      identityOf("ferry", "Ferry", 600);
      delayOf("ferry", 10, 600);
      linkOf("ferry", 600);
      linkOf("ferry", 1000);
      const atFerry = unitMarkup(10);
      await waitFor(() => {
        expect(delayValue()?.innerHTML).toContain(atFerry);
      });
      return { fixture, name, delayOf, linkOf, identityOf, atFerry };
    }

    it("keeps the craft left and its delay until the new craft is named, when the new delay comes first", async () => {
      const { name, delayOf, linkOf, atFerry } = await flyFerry();
      const atProbe = unitMarkup(60);

      delayOf("probe", 60, 940, 1000);
      linkOf("probe", 940, 1000);
      await settleFrames();
      expect(screen.getByText("Ferry")).toBeInTheDocument();
      expect(delayValue()?.innerHTML).toContain(atFerry);

      name("probe", "Probe", 1000);
      await screen.findByText("Probe");
      await waitFor(() => {
        expect(delayValue()?.innerHTML).toContain(atProbe);
      });
    });

    it("keeps the craft left and its delay until the new craft is named, when the new identity comes first", async () => {
      const { name, delayOf, linkOf, identityOf, atFerry } = await flyFerry();
      const atProbe = unitMarkup(60);

      identityOf("probe", "Probe", 940, 1000);
      await settleFrames();
      expect(screen.getByText("Ferry")).toBeInTheDocument();
      expect(delayValue()?.innerHTML).toContain(atFerry);

      delayOf("probe", 60, 940, 1000);
      linkOf("probe", 940, 1000);
      name("probe", "Probe", 1000);
      await screen.findByText("Probe");
      await waitFor(() => {
        expect(delayValue()?.innerHTML).toContain(atProbe);
      });
    });

    it("awaits a craft's delay again on a switch back to it, rather than the figure from before the switch away", async () => {
      const { name, delayOf, linkOf } = await flyFerry();
      const atProbe = unitMarkup(60);
      name("probe", "Probe", 1000);
      delayOf("probe", 60, 940, 1000);
      linkOf("probe", 940, 1000);
      await waitFor(() => {
        expect(delayValue()?.innerHTML).toContain(atProbe);
      });

      name("ferry", "Ferry", 1100);
      await screen.findByText("Ferry");
      await waitFor(() => {
        expect(delayValue()?.textContent).toContain("Awaiting first signal");
      });
    });

    describe("and the switch loads the flight scene again", () => {
      afterEach(() => {
        vi.useRealTimers();
      });

      const gameState = (
        fixture: ReturnType<typeof setupDelayedStream>,
        state: "loading" | "ready",
      ) =>
        act(() => {
          fixture.transport.emitRaw({
            type: "game-state",
            state,
            scene: "FLIGHT",
            bootId: "boot",
            timelineEpoch: 0,
          });
        });

      /** Runs a load long enough for the header to say so. */
      async function startLoad(fixture: ReturnType<typeof setupDelayedStream>) {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        gameState(fixture, "loading");
        act(() => {
          vi.advanceTimersByTime(1000);
        });
        vi.useRealTimers();
        await settleFrames();
        expect(screen.getByText("Loading Flight")).toBeInTheDocument();
      }

      it("keeps the craft left and its delay while the scene loads", async () => {
        const { fixture, atFerry } = await flyFerry();

        await startLoad(fixture);

        expect(screen.getByText("Ferry")).toBeInTheDocument();
        expect(delayValue()?.innerHTML).toContain(atFerry);
        expect(delayValue()?.textContent).not.toMatch(/awaiting/i);
      });

      it("shows the new craft's name and delay together before the load has ended, with no signal awaited between", async () => {
        const { fixture, name, delayOf, linkOf } = await flyFerry();
        const atProbe = unitMarkup(60);
        await startLoad(fixture);
        const said: string[] = [];
        const watch = new MutationObserver(() => {
          said.push(delayValue()?.textContent ?? "");
        });
        watch.observe(document.body, {
          characterData: true,
          childList: true,
          subtree: true,
        });

        // The new craft is named, with what it had already sent, before the load ends.
        await act(async () => {
          name("probe", "Probe", 1003);
          delayOf("probe", 60, 943, 1003);
          linkOf("probe", 943, 1003);
        });
        await screen.findByText("Probe");
        await settleFrames();
        expect(screen.getByText("Loading Flight")).toBeInTheDocument();
        expect(delayValue()?.innerHTML).toContain(atProbe);

        gameState(fixture, "ready");
        await settleFrames();
        expect(screen.queryByText("Loading Flight")).toBeNull();
        expect(delayValue()?.innerHTML).toContain(atProbe);
        watch.disconnect();
        expect(said.filter((text) => /awaiting/i.test(text))).toEqual([]);
      });

      it("awaits the signal of a craft never heard from", async () => {
        const { fixture, name } = await flyFerry();
        await startLoad(fixture);

        name("probe", "Probe", 1003);
        await screen.findByText("Probe");
        await waitFor(() => {
          expect(delayValue()?.textContent).toContain("Awaiting first signal");
        });
      });

      it("awaits the signal again once a quickload has ended, until the loaded game's own delay", async () => {
        const { fixture, atFerry } = await flyFerry();
        const atLoaded = unitMarkup(60);
        await startLoad(fixture);
        act(() => {
          for (const topic of ["comms.link", "comms.delay"]) {
            fixture.transport.emitRaw({
              type: "event",
              topic,
              name: "timeline-reset",
              keptThroughUt: 1000,
              meta: makeMeta({ vantage: KSC, validAt: 700, timelineEpoch: 1 }),
            });
          }
        });
        gameState(fixture, "ready");
        await waitFor(() => {
          expect(delayValue()?.textContent).toContain("Awaiting first signal");
        });
        expect(delayValue()?.innerHTML).not.toContain(atFerry);

        // The loaded game's own figure is sent with its first moments, a delay before the craft is heard.
        act(() => {
          const first: [string, unknown][] = [
            ["commandCentre.roster", MULTI_ROSTER],
            ["spaceCenter.scene", { scene: "Flight" }],
            ["ksp.activeVessel", { vesselId: "ferry", name: "Ferry" }],
            [
              "comms.delay",
              {
                oneWaySeconds: 60,
                source: CommsDelaySource.SignalDelay,
                meta: { source: "vessel:ferry" },
              },
            ],
          ];
          for (const [topic, payload] of first) {
            fixture.transport.emitRaw({
              type: "stream-data",
              topic,
              payload,
              meta: makeMeta({
                vantage: KSC,
                validAt: 701,
                deliveredAt: 701,
                timelineEpoch: 1,
              }),
            });
          }
        });
        await waitFor(() => {
          expect(delayValue()?.innerHTML).toContain(atLoaded);
        });
        await settleFrames();
      });
    });
  });

  it("keeps the vessel's name until the delayed view reaches its destruction", async () => {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    await fixture.flyAt(146);
    fixture.emit(
      "ksp.activeVessel",
      { vesselId: "probe", name: "Mun Probe" },
      KSC,
      0,
    );
    // The craft's own samples carry its signal delay, so they reach the view a light-time late.
    for (const validAt of [0, 292]) {
      act(() => {
        fixture.transport.emit(
          "vessel.identity",
          { vesselId: "probe", name: "Mun Probe" },
          {
            vantage: KSC,
            validAt,
            deliveredAt: validAt,
            source: "vessel:probe",
          },
        );
      });
    }
    await screen.findByText("Mun Probe");

    // The game has no active vessel once the craft is destroyed, and says so with no delay.
    fixture.emit("ksp.activeVessel", null, KSC, 1);

    await settleFrames();
    expect(screen.getByText("Mun Probe")).toBeInTheDocument();
    expect(screen.queryByText("not known")).toBeNull();
  });

  describe("a craft destroyed at UT 300, 146 seconds from home", () => {
    const CRASH_UT = 300;

    async function flown(crash: Record<string, unknown> = {}) {
      const fixture = setupDelayedStream();
      render(
        <fixture.Provider>
          <MissionBanner />
        </fixture.Provider>,
      );
      await fixture.flyAt(146);
      const craft = { vesselId: "probe", name: "Mun Probe" };
      const said = (topic: string, payload: unknown, validAt: number) =>
        act(() => {
          fixture.transport.emit(topic, payload, {
            vantage: KSC,
            validAt,
            deliveredAt: validAt,
            source: "vessel:probe",
          });
        });
      fixture.emit("ksp.activeVessel", craft, KSC, 0);
      said("vessel.identity", craft, 0);
      said("vessel.identity", craft, 292);
      await screen.findByText("Mun Probe");

      fixture.emit("ksp.activeVessel", null, KSC, 293);
      said("vessel.identity", null, CRASH_UT);
      said("crash.hasRecent", { recent: true }, CRASH_UT);
      said(
        "crash.lastCrash",
        {
          vesselId: "probe",
          vesselName: "Mun Probe",
          eventKind: "Crash",
          ut: CRASH_UT,
          ...crash,
        },
        CRASH_UT,
      );
      await settleFrames();
      /* The craft's last signals are what the view sees next, one delay late. */
      const seeEnd = async () => {
        fixture.linkAt(true, 400, 146, KSC);
        await settleFrames();
      };
      return { fixture, said, seeEnd };
    }

    it("says the craft was destroyed once the delayed view reaches the crash, and not before", async () => {
      const { seeEnd } = await flown();
      expect(screen.getByText("Mun Probe")).toBeInTheDocument();
      expect(screen.queryByText(/destroyed/)).toBeNull();

      await seeEnd();
      expect(await screen.findByText("destroyed")).toBeInTheDocument();
      expect(screen.getByText("Mun Probe")).toBeInTheDocument();
      expect(screen.queryByText("not known")).toBeNull();
    });

    it.each([
      "Flight",
      "SpaceCenter",
    ])("names the craft on a page opened after the crash and before its signal, with the game at %s, and stops once the loss arrives", async (scene) => {
      const fixture = setupDelayedStream();
      render(
        <fixture.Provider>
          <MissionBanner />
        </fixture.Provider>,
      );
      await waitFor(() =>
        expect(fixture.transport.isSubscribed("vessel.identity")).toBe(true),
      );
      const said = (payload: unknown, validAt: number, deliveredAt: number) =>
        act(() => {
          fixture.transport.emit("vessel.identity", payload, {
            vantage: KSC,
            validAt,
            deliveredAt,
            source: "vessel:probe",
          });
        });
      fixture.emit("commandCentre.roster", MULTI_ROSTER, KSC, CRASH_UT + 20);
      fixture.emit("spaceCenter.scene", { scene }, KSC, CRASH_UT + 20);
      fixture.emit("ksp.activeVessel", null, KSC, CRASH_UT + 20);
      fixture.emit(
        "comms.delay",
        { source: CommsDelaySource.None },
        KSC,
        CRASH_UT + 20,
      );
      said({ vesselId: "probe", name: "Mun Probe" }, 174, CRASH_UT + 20);
      await settleFrames();
      expect(screen.getByText("Mun Probe")).toBeInTheDocument();
      expect(screen.queryByText("not known")).toBeNull();

      said(null, CRASH_UT, CRASH_UT + 146);
      await settleFrames();
      await waitFor(() => expect(screen.queryByText("Mun Probe")).toBeNull());
    });

    it("says not known when the crash on record is another craft's, from before this one was last seen", async () => {
      const { seeEnd } = await flown({ vesselId: "earlier", ut: 20 });
      await seeEnd();
      expect(await screen.findByText("not known")).toBeInTheDocument();
      expect(screen.queryByText("destroyed")).toBeNull();
    });

    it("names the next craft flown and drops the word", async () => {
      const { fixture, seeEnd } = await flown();
      await seeEnd();
      await screen.findByText("destroyed");

      fixture.emit(
        "ksp.activeVessel",
        { vesselId: "next", name: "Rescue 1" },
        KSC,
        700,
      );
      expect(await screen.findByText("Rescue 1")).toBeInTheDocument();
      expect(screen.queryByText("destroyed")).toBeNull();
    });
  });

  it("says disconnected when there is no path, never a zero or the held delay", async () => {
    const atDelay = unitMarkup(187.4);
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    await fixture.flyAt(187.4);
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atDelay);
    });

    fixture.emit("comms.delay", { source: CommsDelaySource.None }, KSC, 1000);
    fixture.linkAt(false, 1000, 187.4, KSC);

    await waitFor(() => {
      expect(delayValue()?.textContent).toBe("Signal delay: disconnected");
    });
    expect(delayValue()?.innerHTML).not.toContain(atDelay);
    expect(delayValue()?.innerHTML).not.toContain(unitMarkup(0));
  });

  it("follows the command centre selection", async () => {
    const atDelay = unitMarkup(187.4);
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    await fixture.flyAt(187.4);
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atDelay);
    });

    fireEvent.click(
      await screen.findByRole("button", {
        name: "Command centre vantage: KSC (home)",
      }),
    );
    fireEvent.pointerDown(
      within(screen.getByRole("listbox")).getByText("Ground Station 1"),
    );
    await fixture.flyAt(187.4, GS1, 1000);
    /*
     * The view clock on Ground Station 1's own frames: its link edge at UT 1000
     * plus one light-time. The header is judged only once those have landed.
     */
    await screen.findByText("Y1 D1 00:19:47");

    // `comms.delay` is the home centre's light-time. Nothing on the wire says
    // how far Ground Station 1 is, so the header must not quote home's figure
    // as if it were.
    await waitFor(() => {
      expect(delayValue()?.textContent).toContain(
        "Signal delay from this command centre is not reported",
      );
    });
    expect(delayValue()?.innerHTML).not.toContain(atDelay);
  });

  it("leaves the delay out once the selected centre is the craft itself", async () => {
    const atDelay = unitMarkup(187.4);
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
        <SubjectSample />
      </fixture.Provider>,
    );
    await fixture.flyAt(187.4);
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atDelay);
    });

    act(() => {
      fixture.client.setVantage(CRAFT);
    });
    // Two samples, because one is not a timeline: the subject has to be readable at view time before the session knows it is standing on it.
    for (const validAt of [0, 2 * 187.4]) {
      act(() => {
        fixture.transport.emit(
          "vessel.orbit",
          {
            referenceBodyIndex: 1,
            sma: 700_000,
            ecc: 0.01,
            inc: 0,
            lan: 0,
            argPe: 0,
            meanAnomalyAtEpoch: 0,
            epoch: 10,
            mu: 3.5316e12,
            meta: { source: CRAFT, quality: 0 },
          },
          { validAt, deliveredAt: validAt, vantage: CRAFT },
        );
      });
    }

    await waitFor(() => {
      expect(screen.queryByText("Delay")).toBeNull();
    });
    // And the clock runs at that zero: the store reads the craft's latest sample, no longer held a light-time behind it.
    await screen.findByText("subject sample at UT 374.8");
    expect(screen.getByText("Y1 D1 00:06:14")).toBeInTheDocument();
  });
});

const CENTRE_DELAYS = {
  centres: [
    { id: GS1, oneWaySeconds: 42.5 },
    { id: CRAFT, oneWaySeconds: 0 },
  ],
};

/**
 * Each centre's own delays, published the way the mod does: every tick, so the
 * reading is current at the view clock's confirmed edge rather than held.
 */
function centreDelaysAt(
  fixture: ReturnType<typeof setupDelayedStream>,
  vantage: string,
  ut: number,
  seconds: number,
) {
  fixture.emit("commandCentre.activeVesselDelay", CENTRE_DELAYS, vantage, ut);
  fixture.emit(
    "commandCentre.activeVesselDelay",
    CENTRE_DELAYS,
    vantage,
    ut + 2 * seconds,
  );
}

describe("MissionBanner signal delay at a centre other than home", () => {
  it("shows that centre's own delay, the one its view clock runs on", async () => {
    const atOwn = unitMarkup(42.5);
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.client.setVantage(GS1);
    });
    await fixture.flyAt(187.4, GS1);
    centreDelaysAt(fixture, GS1, 0, 42.5);

    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atOwn);
    });
    expect(delayValue()?.innerHTML).not.toContain(unitMarkup(187.4));
  });

  it("quotes no figure for a centre with no delay of its own, home's included", async () => {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.client.setVantage("ground:unrouted");
    });
    await fixture.flyAt(187.4, "ground:unrouted");
    centreDelaysAt(fixture, "ground:unrouted", 0, 187.4);

    await waitFor(() => {
      expect(delayValue()?.textContent).toContain("is not reported");
    });
    expect(delayValue()?.textContent).not.toContain("via home");
    expect(delayValue()?.innerHTML).not.toContain(unitMarkup(187.4));
    expect(delayValue()?.textContent).not.toContain("disconnected");
  });

  it("says disconnected, never awaiting a first signal, at a centre the mod says has no route to the craft", async () => {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.client.setVantage("ground:unrouted");
    });
    fixture.emit("commandCentre.roster", MULTI_ROSTER, "ground:unrouted");
    fixture.emit("spaceCenter.scene", { scene: "Flight" }, "ground:unrouted");
    fixture.emit(
      "comms.delay",
      { oneWaySeconds: 187.4, source: CommsDelaySource.SignalDelay },
      "ground:unrouted",
    );
    await screen.findByText("Delay");
    fixture.emit(
      "commandCentre.activeVesselDelay",
      { centres: [], noRoute: true },
      "ground:unrouted",
      0,
    );

    await waitFor(() => {
      expect(delayValue()?.textContent).toBe("Signal delay: disconnected");
    });
    expect(delayValue()?.textContent).not.toContain("Awaiting first signal");
  });

  it("still awaits the first signal in the first delay after a switch to a centre that has a route", async () => {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.client.setVantage(GS1);
    });
    fixture.emit("commandCentre.roster", MULTI_ROSTER, GS1);
    fixture.emit("spaceCenter.scene", { scene: "Flight" }, GS1);
    fixture.emit(
      "comms.delay",
      { oneWaySeconds: 42.5, source: CommsDelaySource.SignalDelay },
      GS1,
    );
    await screen.findByText("Delay");
    fixture.emit(
      "commandCentre.activeVesselDelay",
      { centres: [], noRoute: false },
      GS1,
      0,
    );

    await waitFor(() => {
      expect(delayValue()?.textContent).toContain("Awaiting first signal");
    });
    expect(delayValue()?.textContent).not.toContain("disconnected");
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
  });

  it("still says disconnected at a centre with no route of its own once the link is down", async () => {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    act(() => {
      fixture.client.setVantage("ground:unrouted");
    });
    await fixture.flyAt(187.4, "ground:unrouted");
    centreDelaysAt(fixture, "ground:unrouted", 0, 187.4);
    await waitFor(() => {
      expect(delayValue()?.textContent).toContain("is not reported");
    });

    fixture.linkAt(false, 1000, 187.4, "ground:unrouted");
    await waitFor(() => {
      expect(delayValue()?.textContent).toBe("Signal delay: disconnected");
    });
  });
});

/** A peer link that says only where mission control stands, when told to. */
class PeerAt extends PeerClientService {
  private centre: string | null = null;
  private readonly centreListeners = new Set<
    (centreId: string | null) => void
  >();

  override getHostCommandCentre(): string | null {
    return this.centre;
  }

  override onHostCommandCentreChange(
    cb: (centreId: string | null) => void,
  ): () => void {
    this.centreListeners.add(cb);
    cb(this.centre);
    return () => this.centreListeners.delete(cb);
  }

  tell(centreId: string | null): void {
    this.centre = centreId;
    for (const cb of this.centreListeners) cb(centreId);
  }
}

/**
 * A pilot's header over a real client and store, told where mission control
 * stands. The pilot's own clock runs aboard at zero, so the store is handed a
 * plain clock rather than the auto-built one; the header reads the delay
 * figures off the wire itself. The message that tells a real peer link is
 * covered where the service is (`host-command-centre-peer`).
 */
function renderPilot({ hosting = false } = {}) {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const clock = new ViewClock();
  const store = new TimelineStore(clock);
  const peer = new PeerAt();
  const tell = (centreId: string | null) =>
    act(() => {
      peer.tell(centreId);
    });
  const emit = (topic: string, payload: unknown, validAt = 400) =>
    act(() => {
      transport.emit(topic, payload, {
        vantage: CRAFT,
        validAt,
        deliveredAt: validAt,
      });
    });
  const screenTree = (
    <ScreenProvider value="pilot">
      <TelemetryProvider client={client} store={store}>
        <MissionBanner />
        <LinkReport />
      </TelemetryProvider>
    </ScreenProvider>
  );
  const view = render(
    hosting ? (
      screenTree
    ) : (
      <PeerClientProvider client={peer}>{screenTree}</PeerClientProvider>
    ),
  );
  act(() => {
    client.setVantage(CRAFT);
  });

  /** Aboard a craft in flight, 187.4 s from home, with the link as given. */
  const fly = async (connected: boolean, routeHome?: boolean) => {
    act(() => {
      clock.observeSample(400, 400);
    });
    emit("commandCentre.roster", MULTI_ROSTER);
    emit("spaceCenter.scene", { scene: "Flight" });
    await screen.findByText("Delay");
    /*
     * A `StubTransport` emit is subscription-gated, and the field that reads
     * the link and both delays subscribes in an effect after the caption is
     * on screen.
     */
    await waitFor(() => {
      expect(transport.isSubscribed("comms.link")).toBe(true);
      expect(transport.isSubscribed("comms.delay")).toBe(true);
      expect(transport.isSubscribed("commandCentre.activeVesselDelay")).toBe(
        true,
      );
    });
    emit("comms.delay", {
      oneWaySeconds: 187.4,
      source: CommsDelaySource.SignalDelay,
    });
    emit("commandCentre.activeVesselDelay", CENTRE_DELAYS);
    emit("comms.link", { connected, routeHome });
    await screen.findByText(connected ? "link up" : "link down");
  };
  return { ...view, tell, fly, emit };
}

describe("MissionBanner signal delay on a hosting pilot", () => {
  afterEach(() => {
    act(() => {
      peerHostService.setCommandCentre(null);
    });
  });

  it("reads the delay to the centre the hosting screen itself stands at", async () => {
    const expected = unitMarkup(187.4);
    act(() => {
      peerHostService.setCommandCentre(KSC);
    });
    const { fly } = renderPilot({ hosting: true });
    await fly(true);

    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(expected);
    });
  });

  it("says disconnected on a hosting pilot whose seat is told it has no route home", async () => {
    act(() => {
      peerHostService.setCommandCentre(KSC);
    });
    const { fly } = renderPilot({ hosting: true });
    await fly(true, false);

    await waitFor(() => {
      expect(delayValue()?.textContent).toBe("Signal delay: disconnected");
    });
  });

  it("follows the hosting screen's centre as it moves", async () => {
    const expected = unitMarkup(42.5);
    act(() => {
      peerHostService.setCommandCentre(KSC);
    });
    const { fly } = renderPilot({ hosting: true });
    await fly(true);

    act(() => {
      peerHostService.setCommandCentre(GS1);
    });
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(expected);
    });
  });
});

describe("MissionBanner command centre field on the pilot screen", () => {
  it("is left out while the frames are from a craft", async () => {
    const { fly } = renderPilot();
    await fly(true);

    expect(screen.queryByText("Command centre")).toBeNull();
  });
});

describe("MissionBanner signal delay aboard the craft", () => {
  it("shows the delay to mission control's home centre, not zero", async () => {
    const expected = unitMarkup(187.4);
    const { tell, fly, container } = renderPilot();
    tell(KSC);
    await fly(true);

    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(expected);
    });
    await expectNoA11yViolations(container);
  });

  it("follows mission control to a centre with its own route", async () => {
    const expected = unitMarkup(42.5);
    const { tell, fly } = renderPilot();
    tell(KSC);
    await fly(true);

    tell(GS1);
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(expected);
    });
  });

  it("quotes no figure when mission control's centre has no delay of its own", async () => {
    const { tell, fly } = renderPilot();
    tell("ground:unrouted");
    await fly(true);

    await waitFor(() => {
      expect(delayValue()?.textContent).toContain("is not reported");
    });
    expect(delayValue()?.textContent).not.toContain("via home");
    expect(delayValue()?.innerHTML).not.toContain(unitMarkup(187.4));
  });

  it("says disconnected at mission control's unrouted centre once the link is down", async () => {
    const { tell, fly } = renderPilot();
    tell("ground:unrouted");
    await fly(false);

    await waitFor(() => {
      expect(delayValue()?.textContent).toBe("Signal delay: disconnected");
    });
  });

  it("says disconnected in a blackout, however close the craft was", async () => {
    const { tell, fly } = renderPilot();
    tell(GS1);
    await fly(false);

    await waitFor(() => {
      expect(delayValue()?.textContent).toBe("Signal delay: disconnected");
    });
  });

  it("says disconnected when the craft's own seat is told it has no route home, though its link reads up", async () => {
    const { tell, fly } = renderPilot();
    tell(KSC);
    await fly(true, false);

    await waitFor(() => {
      expect(delayValue()?.textContent).toBe("Signal delay: disconnected");
    });
  });

  it("reads the delay again once the seat is no longer told there is no route home", async () => {
    const expected = unitMarkup(187.4);
    const { tell, fly } = renderPilot();
    tell(KSC);
    await fly(true, false);
    await waitFor(() => {
      expect(delayValue()?.textContent).toBe("Signal delay: disconnected");
    });

    await fly(true);
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(expected);
    });
  });

  it("leaves the delay out when mission control stands aboard this same craft", async () => {
    const { tell, fly } = renderPilot();
    await fly(false);
    expect(screen.getByText("Delay")).toBeInTheDocument();

    tell(CRAFT);

    await waitFor(() => {
      expect(screen.queryByText("Delay")).toBeNull();
    });
    await act(async () => {});
  });

  it("gives no number before mission control has said where it stands", async () => {
    const { fly } = renderPilot();
    await fly(true);

    await waitFor(() => {
      expect(delayValue()?.textContent).toContain(
        "Signal delay to mission control unknown",
      );
    });
  });
});

describe("MissionBanner aboard, on a switch to another craft", () => {
  const emitted = (rig: ReturnType<typeof renderPilot>, craft: string) => ({
    named: (ut: number) =>
      rig.emit("ksp.activeVessel", { vesselId: craft, name: craft }, ut),
    delay: (seconds: number, ut: number) =>
      rig.emit(
        "comms.delay",
        {
          oneWaySeconds: seconds,
          source: CommsDelaySource.SignalDelay,
          meta: { source: `vessel:${craft}` },
        },
        ut,
      ),
    link: (ut: number) =>
      rig.emit(
        "comms.link",
        { connected: true, meta: { source: `vessel:${craft}` } },
        ut,
      ),
  });

  it.each([
    ["home", KSC],
    ["a centre with its own route", GS1],
  ])("awaits the new craft's delay to %s rather than quoting the craft left behind's", async (_where, centre) => {
    const left = unitMarkup(centre === KSC ? 187.4 : 42.5);
    const next = unitMarkup(23);
    const rig = renderPilot();
    rig.tell(centre);
    await rig.fly(true);
    const first = emitted(rig, "first");
    const second = emitted(rig, "second");
    first.named(400);
    first.delay(187.4, 400);
    first.link(400);
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(left);
    });

    second.named(401);
    second.link(401);
    await screen.findByText("second");
    await waitFor(() => {
      expect(delayValue()?.textContent).toContain("Awaiting first signal");
    });
    expect(delayValue()?.innerHTML).not.toContain(left);

    rig.emit(
      "commandCentre.activeVesselDelay",
      {
        centres: [{ id: GS1, oneWaySeconds: 23 }],
        meta: { source: "vessel:second" },
      },
      402,
    );
    second.delay(23, 402);
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(next);
    });
  });

  it("keeps the craft left and its delay until the new craft is named", async () => {
    const left = unitMarkup(187.4);
    const next = unitMarkup(23);
    const rig = renderPilot();
    rig.tell(KSC);
    await rig.fly(true);
    const first = emitted(rig, "first");
    const second = emitted(rig, "second");
    first.named(401);
    first.delay(187.4, 401);
    first.link(401);
    await screen.findByText("first");
    await settleFrames();
    expect(delayValue()?.innerHTML).toContain(left);

    second.delay(23, 402);
    second.link(402);
    await settleFrames();
    expect(screen.getByText("first")).toBeInTheDocument();
    expect(delayValue()?.innerHTML).toContain(left);

    second.named(402);
    await screen.findByText("second");
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(next);
    });
  });
});

describe("MissionBanner aboard a craft destroyed out of contact", () => {
  it("says the craft was destroyed as soon as the report of its end arrives", async () => {
    const rig = renderPilot();
    rig.tell(KSC);
    await rig.fly(true, false);
    const craft = { vesselId: "probe", name: "Mun Probe" };
    rig.emit("ksp.activeVessel", craft, 400);
    rig.emit("vessel.identity", craft, 400);
    await screen.findByText("Mun Probe");

    rig.emit("ksp.activeVessel", null, 401);
    rig.emit("vessel.identity", null, 401);
    rig.emit("crash.hasRecent", { recent: true }, 400.5);
    rig.emit(
      "crash.lastCrash",
      {
        vesselId: "probe",
        vesselName: "Mun Probe",
        eventKind: "Crash",
        ut: 400.5,
      },
      400.5,
    );
    expect(await screen.findByText("destroyed")).toBeInTheDocument();
    expect(screen.getByText("Mun Probe")).toBeInTheDocument();
    expect(screen.queryByText("not known")).toBeNull();
  });
});

describe("MissionBanner delay at zero", () => {
  /**
   * The delay field mounts on the frame after the scene says Flight and the
   * link is published only once it is on screen, so the link follows the
   * field rather than the scene.
   */
  async function flyUnder(oneWaySeconds: number, connected = true) {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    fixture.emit("commandCentre.roster", MULTI_ROSTER, KSC);
    fixture.emit("spaceCenter.scene", { scene: "Flight" }, KSC);
    await screen.findByText("Delay");
    fixture.emit(
      "comms.delay",
      { oneWaySeconds, source: CommsDelaySource.None },
      KSC,
    );
    fixture.linkAt(connected, 0, oneWaySeconds, KSC);
    return fixture;
  }

  it("draws no Delay field when delay is switched off", async () => {
    await flyUnder(0);

    await waitFor(() => expect(screen.queryByText("Delay")).toBeNull());
    expect(screen.queryByText(/signal delay/i)).toBeNull();
    await act(async () => {});
  });

  it("draws no Delay field for a delay inside the dead zone", async () => {
    await flyUnder(ZERO_DELAY_DEAD_ZONE_SECONDS / 2);

    await waitFor(() => expect(screen.queryByText("Delay")).toBeNull());
    await act(async () => {});
  });

  it("draws the field for a delay just above zero", async () => {
    await flyUnder(0.0007);

    await waitFor(() => expect(delayValue()?.textContent).toContain("1 ms"));
    // The field stays mounted with a ticking clock beside it, so the act scope is held across the frames the tree is kept for.
    for (let frame = 0; frame < 4; frame++) {
      await act(
        () =>
          new Promise<void>((done) => {
            requestAnimationFrame(() => done());
          }),
      );
    }
  });

  it("draws a delay under a second in milliseconds, as Comm Signal does, never as a whole-second zero", async () => {
    await flyUnder(0.0016);

    await waitFor(() => expect(delayValue()?.textContent).toMatch(/2\s*ms/));
    expect(delayValue()?.textContent).not.toMatch(/\b0\s*s\b/);
    for (let frame = 0; frame < 4; frame++) {
      await act(
        () =>
          new Promise<void>((done) => {
            requestAnimationFrame(() => done());
          }),
      );
    }
  });

  it("still says disconnected where the link is down, the same as with delay on", async () => {
    await flyUnder(0, false);

    await waitFor(() =>
      expect(screen.getByText(/disconnected/)).toBeInTheDocument(),
    );
    expect(screen.getByText("Delay")).toBeInTheDocument();
    await act(async () => {});
  });
});

describe("MissionBanner vessel and EVA fields with the active craft out of contact", () => {
  const mount = async () => {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <MissionBanner />
      </fixture.Provider>,
    );
    await fixture.flyAt(4);
    return fixture;
  };

  it("says the vessel is not known while flying with no identity, never another craft", async () => {
    const atDelay = unitMarkup(4);
    await mount();
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atDelay);
    });
    const caption = await screen.findByText("Vessel");
    expect(caption.nextElementSibling).toHaveTextContent(/not known/i);
  });
});

/** The layer Planning lays over a screen in flight, standing at the start of its timeline. */
function planningOverlay(
  delaySeconds?: number | null,
  world?: Parameters<typeof buildModeLayer>[1],
  linkConnected?: boolean,
) {
  const baseUt = 1000;
  const { frames } = planningFrames({
    baseUt,
    craft: {
      name: "Mun Probe",
      mass: value("t", 1),
      dryMass: value("t", 1),
      dvReady: false,
      stages: [],
    },
    parts: { parts: [] },
    flying: {
      vesselId: "probe",
      launchUt: null,
      situation: Situation.Orbiting,
      nodes: [],
      planner: null,
    },
  });
  const delay =
    delaySeconds === undefined
      ? []
      : [
          JSON.stringify({
            type: "stream-data",
            topic: "comms.delay",
            payload: { oneWaySeconds: delaySeconds },
            meta: {
              source: "system",
              validAt: baseUt,
              deliveredAt: baseUt,
              seq: 1000,
              vantage: "meta",
              active: true,
              staleness: 0,
              timelineEpoch: 0,
            },
          }),
        ];
  const link =
    linkConnected === undefined
      ? []
      : [
          JSON.stringify({
            type: "stream-data",
            topic: "comms.link",
            payload: { connected: linkConnected },
            meta: {
              source: "system",
              validAt: baseUt,
              deliveredAt: baseUt,
              seq: 1001,
              vantage: "meta",
              active: true,
              staleness: 0,
              timelineEpoch: 0,
            },
          }),
        ];
  const overlay = buildModeLayer(
    {
      mode: "planning",
      entry: 1,
      modelled: true,
      frames: [...frames, ...delay, ...link],
    },
    world,
  );
  if (!overlay) throw new Error("no layer");
  overlay.store.clock.scrubTo(baseUt);
  overlay.store.beginFrame();
  return overlay;
}

describe("the time MissionBanner shows while a mode is on", () => {
  it("keeps the game's time in Planning, advancing as live samples land", async () => {
    const fixture = setupTelemetryStream();
    render(
      <fixture.Provider>
        <TelemetryOverlayProvider overlay={planningOverlay()}>
          <MissionBanner />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    // formatKspDate(98_557) === "Y1 D5 03:22:37"; the plan stands at UT 1000.
    fixture.advanceTo(98_557);
    await waitFor(() => {
      expect(screen.getByText("Y1 D5 03:22:37")).toBeInTheDocument();
    });
    fixture.advanceTo(20_560_520);
    await waitFor(() => {
      expect(screen.getByText("Y3 D100 05:15:20")).toBeInTheDocument();
    });
  });

  it("follows the recording in a replay, whatever the live game does", async () => {
    const fixture = setupTelemetryStream();
    render(
      <fixture.Provider>
        <TelemetryOverlayProvider
          overlay={{ ...planningOverlay(), mode: "replay" }}
        >
          <MissionBanner />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    fixture.advanceTo(98_557);
    // formatKspDate(1000) === "Y1 D1 00:16:40", where the recording stands.
    await waitFor(() => {
      expect(screen.getByText("Y1 D1 00:16:40")).toBeInTheDocument();
    });
    expect(screen.queryByText("Y1 D5 03:22:37")).toBeNull();
  });
});

describe("MissionBanner in Planning, in flight", () => {
  async function planning(delaySeconds?: number | null) {
    const fixture = setupDelayedStream();
    const overlay = planningOverlay(delaySeconds);
    render(
      <fixture.Provider>
        <TelemetryOverlayProvider overlay={overlay}>
          <MissionBanner />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    fixture.emit("commandCentre.roster", MULTI_ROSTER, KSC);
    fixture.emit("spaceCenter.scene", { scene: "Flight" }, KSC);
    await screen.findByText("Delay");
    await screen.findByRole("button", {
      name: "Command centre vantage: KSC (home)",
    });
    await settleFrames();
  }

  it("names the craft being planned for", async () => {
    await planning();
    expect(screen.getByText("Mun Probe")).toBeInTheDocument();
    expect(screen.queryByText("not known")).toBeNull();
  });

  it("shows the delay the plan predicts for the moment on screen", async () => {
    await planning(4);
    expect(delayValue()?.textContent).toMatch(/\b4\s*s$/);
  });

  it("shows no figure, and awaits nothing, where the plan predicts no delay", async () => {
    await planning();
    expect(delayValue()?.textContent).toContain(NULL_DISPLAY);
    expect(screen.queryByText(/awaiting/i)).toBeNull();
  });

  it("shows no figure where the plan predicts no path home", async () => {
    await planning(null);
    expect(delayValue()?.textContent).toContain(NULL_DISPLAY);
    expect(screen.queryByText(/awaiting/i)).toBeNull();
  });
});

describe("MissionBanner in a replay, in flight", () => {
  async function replay(linkConnected: boolean) {
    const fixture = setupDelayedStream();
    render(
      <fixture.Provider>
        <TelemetryOverlayProvider
          overlay={{
            ...planningOverlay(4, undefined, linkConnected),
            mode: "replay",
          }}
        >
          <MissionBanner />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    fixture.emit("commandCentre.roster", MULTI_ROSTER, KSC);
    fixture.emit("spaceCenter.scene", { scene: "Flight" }, KSC);
    await screen.findByRole("button", {
      name: "Command centre vantage: KSC (home)",
    });
    await settleFrames();
  }

  it("shows the delay the recording holds beside a link it recorded as up", async () => {
    await replay(true);
    expect(screen.getByText("Delay")).toBeInTheDocument();
    expect(delayValue()?.textContent).toMatch(/\b4\s*s$/);
  });

  it("says disconnected for a link the recording holds as down", async () => {
    await replay(false);
    expect(delayValue()?.textContent).toContain("disconnected");
  });
});

describe("MissionBanner entering Planning with the link up", () => {
  /*
   * As the dashboard lays Planning over a screen in flight: the link to the
   * craft stays the live game's, and the plan holds no delay until its first
   * run is worked out.
   */
  const liveLinkPlanning = (delaySeconds?: number | null) =>
    planningOverlay(delaySeconds, {
      isWorld: isWorldTopic,
      isKeptAtHome: (topic) => topic === "comms.link",
      held: [],
    });

  /** A screen in flight with the link up and a live delay, then Planning laid over it with its run worked out. */
  async function planningOverLiveLink(delaySeconds: number | null) {
    const atDelay = unitMarkup(187.4);
    const fixture = setupDelayedStream();
    const { rerender } = render(
      <fixture.Provider>
        <TelemetryOverlayProvider overlay={undefined}>
          <MissionBanner />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    await fixture.flyAt(187.4);
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atDelay);
    });
    rerender(
      <fixture.Provider>
        <TelemetryOverlayProvider overlay={liveLinkPlanning(delaySeconds)}>
          <MissionBanner />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    await settleFrames();
  }

  it("shows the delay the plan predicts once its run is worked out, with the live link up", async () => {
    await planningOverLiveLink(0.078);
    expect(screen.getByText("Delay")).toBeInTheDocument();
    expect(delayValue()?.textContent).toMatch(/78\s*ms$/);
  });

  it("keeps the Delay field where the plan predicts no path home, never hiding it as a zero", async () => {
    await planningOverLiveLink(null);
    expect(screen.getByText("Delay")).toBeInTheDocument();
    expect(delayValue()?.textContent).toContain(NULL_DISPLAY);
    expect(screen.queryByText(/awaiting/i)).toBeNull();
  });

  it("keeps showing the live delay while the plan's first run is worked out, never awaiting a signal", async () => {
    const atDelay = unitMarkup(187.4);
    const fixture = setupDelayedStream();
    const { rerender } = render(
      <fixture.Provider>
        <TelemetryOverlayProvider overlay={undefined}>
          <MissionBanner />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    await fixture.flyAt(187.4);
    await waitFor(() => {
      expect(delayValue()?.innerHTML).toContain(atDelay);
    });

    rerender(
      <fixture.Provider>
        <TelemetryOverlayProvider overlay={liveLinkPlanning()}>
          <MissionBanner />
        </TelemetryOverlayProvider>
      </fixture.Provider>,
    );
    await settleFrames();

    expect(delayValue()?.innerHTML).toContain(atDelay);
    expect(screen.queryByText(/awaiting/i)).toBeNull();
  });
});
