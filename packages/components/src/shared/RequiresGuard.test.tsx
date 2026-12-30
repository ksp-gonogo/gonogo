import {
  clearRegistry,
  type DataSource,
  type DataSourceStatus,
  registerDataSource,
  useHeldOpen,
} from "@ksp-gonogo/core";
import {
  TelemetryClient,
  TelemetryProvider,
  useCommand,
} from "@ksp-gonogo/sitrep-client";
import { StubTransport } from "@ksp-gonogo/sitrep-sdk/testing";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@ksp-gonogo/test-utils";
import { expectNoA11yViolations } from "@ksp-gonogo/ui-kit/testing";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RequiresGuard } from "./RequiresGuard";

function makeSitrepFixture(status: DataSourceStatus): DataSource {
  return {
    id: "sitrep",
    name: "Sitrep Stream",
    status,
    connect: async () => {},
    disconnect: () => {},
    schema: () => [],
    subscribe: () => () => {},
    configSchema: () => [],
    getConfig: () => ({}),
    configure: () => {},
    onStatusChange: () => () => {},
  };
}

// A connected host by default; the host-down tests override it.
beforeEach(() => registerDataSource(makeSitrepFixture("connected")));

// Unmounted before clearRegistry(), which would otherwise re-render a mounted guard outside act().
const renderedTrees: Array<() => void> = [];
afterEach(() => {
  for (const unmount of renderedTrees) unmount();
  renderedTrees.length = 0;
  clearRegistry();
});

function rosterPoint(
  uplinks: Array<{
    id: string;
    ownedPrefixes: string[];
    state: number;
    detail: string | null;
  }>,
) {
  return {
    uplinks: uplinks.map((u) => ({
      id: u.id,
      version: "1.0.0",
      available: true,
      reason: null,
      ownedPrefixes: u.ownedPrefixes,
      health: { state: u.state, detail: u.detail },
    })),
  };
}

function renderGuard(
  children: React.ReactNode,
  props: {
    heldOpenBy?: readonly "crash-ending"[];
    channels?: readonly string[];
    optionalChannels?: readonly string[];
    commands?: readonly string[];
    title?: string;
    awaitsFirstSignal?: boolean | { heading: string };
    compact?: { title: string };
  } = {},
) {
  const transport = new StubTransport();
  const client = new TelemetryClient(transport);
  const view = render(
    <TelemetryProvider client={client}>
      <RequiresGuard
        heldOpenBy={props.heldOpenBy}
        channels={props.channels}
        optionalChannels={props.optionalChannels}
        commands={props.commands}
        title={props.title}
        awaitsFirstSignal={props.awaitsFirstSignal}
        compact={props.compact}
      >
        {children}
      </RequiresGuard>
    </TelemetryProvider>,
  );
  renderedTrees.push(view.unmount);
  return { transport, ...view };
}

describe("RequiresGuard: uplink-health render-gate on REQUIRED channels", () => {
  it("renders children through when no channels are declared", () => {
    renderGuard(<div>widget content</div>);
    expect(screen.getByText("widget content")).toBeInTheDocument();
  });

  it("renders children through while the owning uplink's health hasn't arrived yet", () => {
    renderGuard(<div>widget content</div>, { channels: ["demo.gauge.1"] });
    expect(screen.getByText("widget content")).toBeInTheDocument();
  });

  it("blocks and shows the owning uplink's health.detail when it's degraded", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["demo.gauge.1"],
    });
    act(() =>
      transport.emit(
        "system.uplinks",
        rosterPoint([
          {
            id: "demo",
            ownedPrefixes: ["demo."],
            state: 1,
            detail: "no active CPU selected",
          },
        ]),
      ),
    );
    await waitFor(() =>
      expect(screen.getByText("no active CPU selected")).toBeInTheDocument(),
    );
    expect(screen.queryByText("widget content")).not.toBeInTheDocument();
  });

  it("renders children through once the owning uplink reports healthy", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["demo.gauge.1"],
    });
    act(() =>
      transport.emit(
        "system.uplinks",
        rosterPoint([
          { id: "demo", ownedPrefixes: ["demo."], state: 0, detail: null },
        ]),
      ),
    );
    await waitFor(() =>
      expect(screen.getByText("widget content")).toBeInTheDocument(),
    );
  });

  it("has no axe violations while blocked on an unhealthy uplink", async () => {
    const { transport, container } = renderGuard(<div>widget content</div>, {
      channels: ["demo.gauge.1"],
    });
    act(() =>
      transport.emit(
        "system.uplinks",
        rosterPoint([
          {
            id: "demo",
            ownedPrefixes: ["demo."],
            state: 2,
            detail: "backend down",
          },
        ]),
      ),
    );
    await waitFor(() =>
      expect(screen.getByText("backend down")).toBeInTheDocument(),
    );
    await expectNoA11yViolations(container);
  });
});

function CommandButton({ command }: { command: string }) {
  useCommand(command as never);
  return <div>widget content</div>;
}

describe("RequiresGuard: gated by the commands a widget sends", () => {
  async function leaveFlightWithDelays(
    transport: StubTransport,
    activeVessel: string[],
  ) {
    await waitFor(() => {
      expect(transport.isSubscribed("system.uplink.delays")).toBe(true);
    });
    act(() => {
      transport.emit("system.uplink.delays", {
        activeVessel,
        elsewhere: [],
      } as never);
    });
    await leaveFlight(transport, ["ksp.activeVessel"]);
  }

  it("shows 'No active vessel' for a widget that reads no craft Topic and sends a craft command", async () => {
    const { transport } = renderGuard(
      <CommandButton command="demo.craft.land" />,
      { channels: ["comms.delay"] },
    );
    await leaveFlightWithDelays(transport, ["demo.craft.land"]);
    await waitFor(() =>
      expect(screen.getByText("No active vessel")).toBeInTheDocument(),
    );
    expect(screen.queryByText("widget content")).not.toBeInTheDocument();
  });

  it("gates on a craft command its definition lists even before its control mounts", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      commands: ["vessel.control.setSas"],
    });
    await leaveFlightWithDelays(transport, ["vessel.control.setSas"]);
    await waitFor(() =>
      expect(screen.getByText("No active vessel")).toBeInTheDocument(),
    );
  });

  it("leaves a widget whose craft Topics are answered, whatever commands it sends", async () => {
    // A predicted craft answers the vessel's Topics while the game has no active vessel.
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["vessel.flight"],
      commands: ["vessel.control.setSas"],
    });
    await leaveFlightWithDelays(transport, ["vessel.control.setSas"]);
    await waitFor(() =>
      expect(screen.getByText("No active vessel")).toBeInTheDocument(),
    );
    act(() => {
      transport.emit("vessel.flight", { latitude: 0 } as never);
    });

    await waitFor(() =>
      expect(screen.getByText("widget content")).toBeInTheDocument(),
    );
  });

  it("leaves a widget that requires the bodies and reads the craft optionally, whatever commands it sends", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["trackingStation.bodies"],
      optionalChannels: ["vessel.flight"],
      commands: ["vessel.target.set"],
    });
    await leaveFlightWithDelays(transport, ["vessel.target.set"]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByText("widget content")).toBeInTheDocument();
  });

  it("stays open in flight with the same craft command", async () => {
    const { transport } = renderGuard(
      <CommandButton command="demo.craft.land" />,
      { channels: ["comms.delay"] },
    );
    await waitFor(() => {
      expect(transport.isSubscribed("system.uplink.delays")).toBe(true);
    });
    act(() => {
      transport.emit("system.uplink.delays", {
        activeVessel: ["demo.craft.land"],
        elsewhere: [],
      } as never);
      transport.emit("spaceCenter.scene", { scene: "Flight" });
      transport.emit("ksp.activeVessel", { vesselId: "probe" } as never);
    });
    expect(screen.getByText("widget content")).toBeInTheDocument();
    expect(screen.queryByText("No active vessel")).not.toBeInTheDocument();
  });

  it("leaves a widget whose command is aimed at the ground alone with no vessel", async () => {
    const { transport } = renderGuard(
      <CommandButton command="demo.ground.upgrade" />,
      { channels: ["comms.delay"] },
    );
    await leaveFlightWithDelays(transport, ["demo.craft.land"]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByText("widget content")).toBeInTheDocument();
  });

  it("does not gate before the mod has said which commands address the craft", async () => {
    const { transport } = renderGuard(
      <CommandButton command="demo.craft.land" />,
    );
    await leaveFlight(transport, ["ksp.activeVessel"]);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByText("widget content")).toBeInTheDocument();
  });
});

/** The game at the Space Center with no active vessel: the mod sends every vessel Topic with no value. */
async function leaveFlight(
  transport: StubTransport,
  read: readonly string[] = ["ksp.activeVessel", "vessel.flight"],
) {
  // The stub delivers only to subscribed Topics, so the gate's reads must be in place first.
  await waitFor(() => {
    for (const topic of read) expect(transport.isSubscribed(topic)).toBe(true);
  });
  act(() => {
    transport.emit("spaceCenter.scene", { scene: "SpaceCenter" });
    transport.emit("ksp.activeVessel", null as never);
    transport.emit("vessel.flight", null as never);
  });
}

describe("RequiresGuard: gated by the Topics a widget reads", () => {
  it("shows 'No active vessel' when its vessel Topic says there is none", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["vessel.flight"],
    });
    await leaveFlight(transport);
    await waitFor(() =>
      expect(screen.getByText("No active vessel")).toBeInTheDocument(),
    );
    expect(screen.queryByText("widget content")).not.toBeInTheDocument();
  });

  it.each([
    ["reads a craft Topic with no value", { channels: ["vessel.target"] }],
    [
      "only sends a craft command",
      { commands: ["vessel.control.setThrottle"] },
    ],
  ])("stays open for a lost craft whose loss has not reached the view, for a widget that %s, and closes once it has", async (_, props) => {
    const { transport } = renderGuard(<div>widget content</div>, props);
    await waitFor(() =>
      expect(transport.isSubscribed("vessel.identity")).toBe(true),
    );
    act(() => {
      transport.emit("system.uplink.delays", {
        activeVessel: ["vessel.control.setThrottle"],
      } as never);
      transport.emit("spaceCenter.scene", { scene: "SpaceCenter" });
      transport.emit("ksp.activeVessel", null as never);
      transport.emit("vessel.target", null as never);
      transport.emit("vessel.identity", {
        vesselId: "probe",
        name: "Probe",
      } as never);
    });
    await act(async () => {});
    expect(screen.getByText("widget content")).toBeInTheDocument();
    expect(screen.queryByText("No active vessel")).not.toBeInTheDocument();

    act(() => transport.emit("vessel.identity", null as never));
    await waitFor(() =>
      expect(screen.getByText("No active vessel")).toBeInTheDocument(),
    );
  });

  it("keeps the widget's name as the panel heading while the body is refused", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["vessel.flight"],
      title: "Orbit View",
    });
    await leaveFlight(transport);
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Orbit View" }),
      ).toBeInTheDocument(),
    );
    expect(screen.getByRole("status")).toHaveTextContent("No active vessel");
  });

  it("stays open while a vessel is active, even with a vessel Topic that has no value", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["vessel.target"],
    });
    act(() => {
      transport.emit("spaceCenter.scene", { scene: "Flight" });
      transport.emit("ksp.activeVessel", { vesselId: "probe" } as never);
      transport.emit("vessel.target", null as never);
    });
    await waitFor(() =>
      expect(screen.getByText("widget content")).toBeInTheDocument(),
    );
    expect(screen.queryByText("No active vessel")).not.toBeInTheDocument();
  });

  it("does not gate on a vessel Topic that has not arrived yet", () => {
    renderGuard(<div>widget content</div>, { channels: ["vessel.flight"] });
    expect(screen.getByText("widget content")).toBeInTheDocument();
  });

  it("leaves a widget that reads no vessel Topic alone with no vessel", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["trackingStation.bodies"],
    });
    await leaveFlight(transport, []);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(screen.getByText("widget content")).toBeInTheDocument();
  });

  it("shows the career notice when a career Topic it reads has no value", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["career.status"],
    });
    act(() => {
      transport.emit("spaceCenter.scene", { scene: "SpaceCenter" });
      transport.emit("career.status", null as never);
    });
    await waitFor(() =>
      expect(
        screen.getByText("Career or science save required"),
      ).toBeInTheDocument(),
    );
  });

  it("prioritises an unhealthy REQUIRED channel's message over the vessel gate", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["demo.gauge.1", "vessel.flight"],
    });
    await leaveFlight(transport);
    act(() =>
      transport.emit(
        "system.uplinks",
        rosterPoint([
          {
            id: "demo",
            ownedPrefixes: ["demo."],
            state: 2,
            detail: "backend not selected",
          },
        ]),
      ),
    );
    await waitFor(() =>
      expect(screen.getByText("backend not selected")).toBeInTheDocument(),
    );
    expect(screen.queryByText("No active vessel")).not.toBeInTheDocument();
  });
});

describe("RequiresGuard: 'No telemetry host' takes priority when channels are declared", () => {
  it("shows 'No telemetry host' when the sitrep DataSource is disconnected", () => {
    clearRegistry();
    registerDataSource(makeSitrepFixture("disconnected"));
    renderGuard(<div>widget content</div>, { channels: ["demo.gauge.1"] });
    expect(screen.getByText("No telemetry host")).toBeInTheDocument();
    expect(screen.queryByText("widget content")).not.toBeInTheDocument();
  });

  it("renders children through when the host is connected but the roster hasn't arrived yet (genuine wait)", () => {
    renderGuard(<div>widget content</div>, { channels: ["demo.gauge.1"] });
    expect(screen.getByText("widget content")).toBeInTheDocument();
  });

  it("does not gate on host status when the widget declares no channels at all", () => {
    clearRegistry();
    registerDataSource(makeSitrepFixture("disconnected"));
    renderGuard(<div>widget content</div>);
    expect(screen.getByText("widget content")).toBeInTheDocument();
  });
});

describe("RequiresGuard: held open by the crash a flight ended in", () => {
  /** The craft flies and crashes, then the game leaves flight: the gate is engaged and the crash is on record. */
  const crashThenLeave = async (transport: StubTransport, held = true) => {
    if (held) {
      await waitFor(() =>
        expect(transport.isSubscribed("crash.lastCrash")).toBe(true),
      );
    }
    act(() => {
      transport.emit("spaceCenter.scene", { scene: "Flight" });
      transport.emit("vessel.identity", { vesselId: "doomed" } as never);
      transport.emit("crash.hasRecent", { recent: true });
      transport.emit("crash.lastCrash", { vesselId: "doomed", ut: 1000 });
    });
    // The craft must be rendered flying before it leaves: the gate remembers the craft it last saw, and two emits with no render between them leave it none.
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    await leaveFlight(transport);
    act(() => transport.emit("vessel.identity", null as never));
  };

  it("keeps a widget that declares it on screen once the game has left flight", async () => {
    // The widget is also drawn before the game's first signal, so wait for the gate's own word that it is held open.
    const Held = () => <div>held by {useHeldOpen() ?? "nothing"}</div>;
    const { transport } = renderGuard(<Held />, {
      channels: ["vessel.flight"],
      heldOpenBy: ["crash-ending"],
    });
    await crashThenLeave(transport);
    await waitFor(() =>
      expect(screen.getByText("held by crash-ending")).toBeInTheDocument(),
    );
    expect(screen.queryByText("No active vessel")).not.toBeInTheDocument();
  });

  it("leaves every other vessel widget behind the gate, crash on record or not", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["vessel.flight"],
    });
    await crashThenLeave(transport, false);
    await waitFor(() =>
      expect(screen.getByText("No active vessel")).toBeInTheDocument(),
    );
    expect(screen.queryByText("widget content")).not.toBeInTheDocument();
  });

  it("holds nothing open for a crash on record when no craft has been seen", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      channels: ["vessel.flight"],
      heldOpenBy: ["crash-ending"],
    });
    act(() => {
      transport.emit("crash.hasRecent", { recent: true });
      transport.emit("crash.lastCrash", { vesselId: "long-ago", ut: 10 });
      transport.emit("vessel.identity", null as never);
    });
    await leaveFlight(transport);
    await waitFor(() =>
      expect(screen.getByText("No active vessel")).toBeInTheDocument(),
    );
  });
});

describe("RequiresGuard: a widget with nothing to draw until the link's first report", () => {
  it("shows the awaiting notice in place of the widget until the link reports", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      awaitsFirstSignal: true,
      title: "Crew Status",
    });
    expect(screen.getByText("Awaiting first signal")).toBeInTheDocument();
    expect(screen.queryByText("widget content")).not.toBeInTheDocument();

    act(() => transport.emit("comms.link", { connected: true }));
    await waitFor(() =>
      expect(screen.getByText("widget content")).toBeInTheDocument(),
    );
    expect(screen.queryByText("Awaiting first signal")).not.toBeInTheDocument();
  });

  it("passes a link reported down through, since that is an answer and not a wait", async () => {
    const { transport } = renderGuard(<div>widget content</div>, {
      awaitsFirstSignal: true,
    });
    act(() => transport.emit("comms.link", { connected: false }));
    await waitFor(() =>
      expect(screen.getByText("widget content")).toBeInTheDocument(),
    );
  });

  it("leaves a widget that does not declare it alone while the link is pending", () => {
    renderGuard(<div>widget content</div>);
    expect(screen.getByText("widget content")).toBeInTheDocument();
    expect(screen.queryByText("Awaiting first signal")).not.toBeInTheDocument();
  });

  it("keeps the widget's own heading rather than its registered name", () => {
    renderGuard(<div>widget content</div>, {
      awaitsFirstSignal: { heading: "COMMNET" },
      title: "CommNet Signal",
    });
    expect(screen.getByText("COMMNET")).toBeInTheDocument();
    expect(screen.queryByText("CommNet Signal")).not.toBeInTheDocument();
  });

  it("keeps only the tiny heading in a tiny tile, never part of the wording", () => {
    renderGuard(<div>widget content</div>, {
      awaitsFirstSignal: true,
      title: "CommNet Signal",
      compact: { title: "COMMNET" },
    });
    expect(screen.getByText("COMMNET")).toBeInTheDocument();
    expect(screen.queryByText("Awaiting first signal")).not.toBeInTheDocument();
  });
});

/** Keeps what is typed in itself, so a remount empties it. */
function Notes() {
  const [text, setText] = useState("");
  return (
    <textarea
      aria-label="Notes"
      value={text}
      onChange={(e) => setText(e.target.value)}
    />
  );
}

describe("RequiresGuard: what the operator has typed in a widget", () => {
  const type = () =>
    fireEvent.change(screen.getByLabelText("Notes"), {
      target: { value: "typed" },
    });
  const frame = () =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

  it("stays when the game first reports", async () => {
    const { transport } = renderGuard(<Notes />);
    type();
    act(() => transport.emit("spaceCenter.scene", { scene: "MainMenu" }));
    await frame();
    expect(screen.getByLabelText("Notes")).toHaveValue("typed");
  });

  it.each([
    ["requires", { channels: ["demo.gauge"] }],
    ["reads optionally", { optionalChannels: ["demo.gauge"] }],
  ])("stays when the mod's roster says a Topic the widget %s is not a craft's", async (_, props) => {
    const { transport } = renderGuard(<Notes />, props);
    type();
    act(() =>
      transport.emit("system.uplinks", {
        ...rosterPoint([
          { id: "demo", ownedPrefixes: ["demo."], state: 0, detail: null },
        ]),
        delayRoles: {
          trueNow: ["demo.gauge"],
          heldAtHome: [],
          trueNowPrefixes: [],
        },
      } as never),
    );
    await frame();
    expect(screen.getByLabelText("Notes")).toHaveValue("typed");

    // The roster still decides the gate: with no vessel, a Topic that is not a craft's leaves the widget open.
    act(() => {
      transport.emit("spaceCenter.scene", { scene: "SpaceCenter" });
      transport.emit("ksp.activeVessel", null as never);
      transport.emit("demo.gauge" as never, null as never);
    });
    await frame();
    expect(screen.getByLabelText("Notes")).toHaveValue("typed");
  });
});
