import { installTestHost } from "@ksp-gonogo/sitrep-sdk/testing";
import { act, fireEvent, render, screen } from "@ksp-gonogo/test-utils";
import { CommandDelay } from "@ksp-gonogo/ui-kit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TelemetryClient } from "./client";
import { TelemetryProvider, useViewClockOptional } from "./context";
import { createFakeWallClock } from "./fake-wall-clock";
import { StubTransport } from "./stub-transport";
import { TimelineStore } from "./timeline-store";
import { useCommand } from "./use-command";
import { ViewClock } from "./view-clock";

const COMMAND = "vessel.control.setRcs";

function setup() {
  const wall = createFakeWallClock();
  const transport = new StubTransport();
  const client = new TelemetryClient(transport, undefined, { idPrefix: "t" });
  const clock = new ViewClock({
    nowWall: wall.now,
    warpRate: () => 1,
    delaySeconds: () => 0,
  });
  const store = new TimelineStore(clock);
  function Provider({ children }: { children: React.ReactNode }) {
    return (
      <TelemetryProvider client={client} store={store}>
        {children}
      </TelemetryProvider>
    );
  }
  return { transport, Provider };
}

let dismissRef: ((id: string) => void) | undefined;

function Rcs() {
  const cmd = useCommand(COMMAND);
  dismissRef = cmd.dismiss;
  return (
    <div>
      <button
        type="button"
        onClick={() =>
          void cmd
            .dangerouslySendWithoutInput({ enabled: true })
            .catch(() => {})
        }
      >
        rcs
      </button>
      <span>refusals:{cmd.refusals.map((r) => r.id).join(",")}</span>
      <span>inFlight:{cmd.inFlight.map((c) => c.id).join(",")}</span>
      <CommandDelay handle={cmd} />
    </div>
  );
}

function pendingEntry(clientRequestId: string, dispatchedAt: number) {
  return {
    id: `engine-${clientRequestId}`,
    clientRequestId,
    command: COMMAND,
    label: "Toggle RCS",
    topic: "",
    vantage: "ksc",
    dispatchedAt,
    oneWaySeconds: 5,
    members: [clientRequestId],
  };
}

function settledEntry(clientRequestId: string, settledAt: number) {
  return {
    id: `engine-${clientRequestId}`,
    clientRequestId,
    command: COMMAND,
    label: "Toggle RCS",
    topic: "",
    vantage: "ksc",
    settledAt,
    outcome: "refused",
    code: "notAvailable",
    reason: null,
    detail: null,
    message: null,
  };
}

const flush = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

let removeHost: (() => void) | undefined;
beforeEach(() => {
  removeHost = installTestHost({ useViewClockOptional });
});
afterEach(() => {
  removeHost?.();
  vi.restoreAllMocks();
  dismissRef = undefined;
});

describe("a refusal of this screen's own command, listed by the centre", () => {
  it("is shown once, and stays dismissed while the centre still lists it", async () => {
    const duplicateKeys = vi.spyOn(console, "error");
    const fixture = setup();
    render(
      <fixture.Provider>
        <Rcs />
      </fixture.Provider>,
    );
    const at = (ut: number) => ({ validAt: ut, deliveredAt: ut });
    act(() => {
      fixture.transport.emit("comms.link", { connected: true }, at(100));
    });

    fixture.transport.holdCommands();
    fireEvent.click(screen.getByText("rcs"));
    const [sent] = fixture.transport.sentCommands;
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [pendingEntry(sent.requestId, 100)], settled: [] },
        at(101),
      );
    });

    // The refusal reaches the sender, and the centre lists it for every screen.
    fixture.transport.setCommandHandler(() => ({
      success: false,
      errorCode: "notAvailable",
    }));
    await act(async () => {
      fixture.transport.answerHeldCommands();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [], settled: [settledEntry(sent.requestId, 110)] },
        at(110),
      );
    });
    await flush();
    act(() => {
      fixture.transport.emit("comms.link", { connected: true }, at(111));
    });
    await flush();

    expect(screen.getByText(`refusals:${sent.requestId}`)).toBeTruthy();
    expect(
      duplicateKeys.mock.calls.some((call) =>
        String(call[0]).includes("same key"),
      ),
    ).toBe(false);

    act(() => dismissRef?.(sent.requestId));
    await flush();
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [], settled: [settledEntry(sent.requestId, 110)] },
        at(120),
      );
    });
    await flush();
    expect(screen.getByText("refusals:")).toBeTruthy();
  });
});

describe("a refusal another screen's command met before this screen mounted", () => {
  it("is old news, even when the queue arrives before any other sample", async () => {
    const fixture = setup();
    render(
      <fixture.Provider>
        <Rcs />
      </fixture.Provider>,
    );
    // A reloaded screen: the first thing it hears is the queue, which still lists a refusal from UT 500.
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [], settled: [settledEntry("station-ab12:c1", 500)] },
        { validAt: 800, deliveredAt: 800 },
      );
    });
    await flush();
    expect(screen.getByText("refusals:")).toBeTruthy();
  });

  it("is news when it reaches the centre after this screen first heard the game", async () => {
    const fixture = setup();
    render(
      <fixture.Provider>
        <Rcs />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [], settled: [] },
        { validAt: 800, deliveredAt: 800 },
      );
    });
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [], settled: [settledEntry("station-ab12:c1", 810)] },
        { validAt: 810, deliveredAt: 810 },
      );
    });
    await flush();
    expect(screen.getByText("refusals:station-ab12:c1")).toBeTruthy();
  });
});

describe("a group another screen sent", () => {
  it("is drawn on the rail of a control whose command is one of its members", async () => {
    const fixture = setup();
    render(
      <fixture.Provider>
        <Rcs />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [
            {
              ...pendingEntry("station-ab12:g1", 800),
              command: "system.uplink.group",
              label: "Gear + Toggle RCS",
              members: ["station-ab12:g1", "station-ab12:g2"],
              memberCommands: ["vessel.control.setGear", COMMAND],
            },
          ],
          settled: [],
        },
        { validAt: 801, deliveredAt: 801 },
      );
    });
    await flush();
    expect(screen.getByText("inFlight:station-ab12:g1")).toBeTruthy();
  });

  it("lists a member the craft refused under that member's own command", async () => {
    const fixture = setup();
    render(
      <fixture.Provider>
        <Rcs />
      </fixture.Provider>,
    );
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        { pending: [], settled: [] },
        { validAt: 800, deliveredAt: 800 },
      );
    });
    act(() => {
      fixture.transport.emit(
        "system.uplink.pending",
        {
          pending: [],
          settled: [
            { ...settledEntry("station-ab12:g2", 810), id: "engine-g" },
          ],
        },
        { validAt: 810, deliveredAt: 810 },
      );
    });
    await flush();
    expect(screen.getByText("refusals:station-ab12:g2")).toBeTruthy();
  });
});

describe("a notice the centre has finished with", () => {
  const DISMISS = "system.uplink.dismiss";

  interface QueueParts {
    pending?: ReturnType<typeof pendingEntry>[];
    settled?: ReturnType<typeof settledEntry>[];
    cleared?: { id: string; clientRequestId: string }[];
  }

  function mount(options?: { rail?: boolean }) {
    const fixture = setup();
    const tree = (
      <fixture.Provider>
        {options?.rail === false ? <Unrailed /> : <Rcs />}
      </fixture.Provider>
    );
    const view = render(tree);
    const queue = async (ut: number, parts: QueueParts) => {
      act(() => {
        fixture.transport.emit(
          "system.uplink.pending",
          {
            pending: parts.pending ?? [],
            settled: parts.settled ?? [],
            ...(parts.cleared && {
              cleared: parts.cleared.map((c) => ({
                ...c,
                command: COMMAND,
                vantage: "ksc",
              })),
            }),
          },
          { validAt: ut, deliveredAt: ut },
        );
      });
      await flush();
    };
    const dismissals = () =>
      fixture.transport.sentCommands.filter((c) => c.command === DISMISS);
    return { ...fixture, ...view, queue, dismissals };
  }

  function Unrailed() {
    const cmd = useCommand(COMMAND, { rail: false });
    dismissRef = cmd.dismiss;
    return <span>refusals:{cmd.refusals.map((r) => r.id).join(",")}</span>;
  }

  /** Presses the control and has the game refuse it; the id it was sent under. */
  async function refuseOwn(fixture: ReturnType<typeof mount>) {
    fixture.transport.setCommandHandler(() => ({
      success: false,
      errorCode: "notAvailable",
    }));
    fireEvent.click(screen.getByText("rcs"));
    await flush();
    const [sent] = fixture.transport.sentCommands;
    expect(screen.getByText(`refusals:${sent.requestId}`)).toBeTruthy();
    return sent.requestId;
  }

  it("goes from a screen that was told of another's refusal, and stays gone while the outcome is listed", async () => {
    const screenB = mount();
    const settled = [settledEntry("station-ab12:c1", 110)];
    await screenB.queue(100, { cleared: [] });
    await screenB.queue(110, { settled, cleared: [] });
    expect(screen.getByText("refusals:station-ab12:c1")).toBeTruthy();

    const cleared = [
      { id: "engine-station-ab12:c1", clientRequestId: "station-ab12:c1" },
    ];
    await screenB.queue(111, { settled, cleared });
    expect(screen.getByText("refusals:")).toBeTruthy();

    // The centre keeps only the latest few cleared notices.
    await screenB.queue(112, { settled, cleared: [] });
    expect(screen.getByText("refusals:")).toBeTruthy();
    expect(screenB.dismissals()).toEqual([]);
  });

  it("goes from the screen whose own command was refused", async () => {
    const sender = mount();
    await sender.queue(100, { cleared: [] });
    const id = await refuseOwn(sender);

    await sender.queue(111, { cleared: [{ id: "", clientRequestId: id }] });
    expect(screen.getByText("refusals:")).toBeTruthy();
    expect(sender.dismissals()).toEqual([]);
  });

  it("is never shown when it was cleared before this screen heard of it", async () => {
    const screenB = mount();
    await screenB.queue(100, { cleared: [] });
    const settled = [settledEntry("station-ab12:c1", 110)];
    await screenB.queue(111, {
      settled,
      cleared: [{ id: "e", clientRequestId: "station-ab12:c1" }],
    });
    expect(screen.getByText("refusals:")).toBeTruthy();
    await screenB.queue(112, { settled, cleared: [] });
    expect(screen.getByText("refusals:")).toBeTruthy();
  });

  it("is told to the centre when it is dismissed here, for this screen's own command", async () => {
    const sender = mount();
    await sender.queue(100, { cleared: [] });
    const id = await refuseOwn(sender);

    act(() => dismissRef?.(id));
    await flush();
    expect(screen.getByText("refusals:")).toBeTruthy();
    expect(sender.dismissals().map((c) => c.args)).toEqual([
      { command: COMMAND, clientRequestId: id, id: "" },
    ]);
  });

  it("is told to the centre once when another screen's is dismissed here, and a refusal of that is not shown", async () => {
    const screenB = mount();
    screenB.transport.setCommandHandler(() => ({
      success: false,
      errorCode: "notFound",
    }));
    await screenB.queue(100, { cleared: [] });
    await screenB.queue(110, {
      settled: [settledEntry("station-ab12:c1", 110)],
      cleared: [],
    });

    act(() => dismissRef?.("station-ab12:c1"));
    act(() => dismissRef?.("station-ab12:c1"));
    await flush();
    expect(screen.getByText("refusals:")).toBeTruthy();
    expect(screenB.dismissals().map((c) => c.args)).toEqual([
      { command: COMMAND, clientRequestId: "station-ab12:c1", id: "" },
    ]);
  });

  it("is named by the mod's own id when its sender gave none", async () => {
    const screenB = mount();
    await screenB.queue(100, { cleared: [] });
    await screenB.queue(110, {
      settled: [{ ...settledEntry("", 110), id: "engine-7" }],
      cleared: [],
    });

    act(() => dismissRef?.("uplink:engine-7"));
    await flush();
    expect(screenB.dismissals().map((c) => c.args)).toEqual([
      { command: COMMAND, clientRequestId: "", id: "engine-7" },
    ]);
  });

  it("goes from this screen alone when the mod keeps no record of cleared notices", async () => {
    const screenB = mount();
    await screenB.queue(100, {});
    await screenB.queue(110, {
      settled: [settledEntry("station-ab12:c1", 110)],
    });
    expect(screen.getByText("refusals:station-ab12:c1")).toBeTruthy();

    act(() => dismissRef?.("station-ab12:c1"));
    await flush();
    expect(screen.getByText("refusals:")).toBeTruthy();
    expect(screenB.dismissals()).toEqual([]);
  });

  it("is not told to the centre by a hook that draws its own outcomes", async () => {
    const own = mount({ rail: false });
    await own.queue(100, { cleared: [] });
    await own.queue(110, {
      settled: [settledEntry("station-ab12:c1", 110)],
      cleared: [],
    });

    act(() => dismissRef?.("station-ab12:c1"));
    await flush();
    expect(screen.getByText("refusals:")).toBeTruthy();
    expect(own.dismissals()).toEqual([]);
  });

  it("tells the centre nothing for an id no notice has", async () => {
    const screenB = mount();
    await screenB.queue(100, { cleared: [] });
    act(() => dismissRef?.("local-refusal:x:1"));
    act(() => dismissRef?.("unknown"));
    await flush();
    expect(screenB.dismissals()).toEqual([]);
  });

  const LATE = 200;
  const SENT = 100;

  it("is told to the centre for another screen's command that had no answer", async () => {
    const screenB = mount();
    const pending = [pendingEntry("station-ab12:c1", SENT)];
    await screenB.queue(SENT, { pending, cleared: [] });
    act(() => dismissRef?.("station-ab12:c1"));
    await flush();
    expect(screenB.dismissals()).toEqual([]);

    const other = [pendingEntry("station-ab12:c2", SENT)];
    await screenB.queue(LATE, { pending: other, cleared: [] });
    expect(screen.getByText("inFlight:station-ab12:c2")).toBeTruthy();
    act(() => dismissRef?.("station-ab12:c2"));
    await flush();
    expect(screen.getByText("inFlight:")).toBeTruthy();
    expect(screenB.dismissals().map((c) => c.args)).toEqual([
      { command: COMMAND, clientRequestId: "station-ab12:c2", id: "" },
    ]);
  });

  it("goes from a screen that was showing another's command with no answer, and stays gone", async () => {
    const screenB = mount();
    const pending = [pendingEntry("station-ab12:c1", SENT)];
    const cleared = [{ id: "", clientRequestId: "station-ab12:c1" }];
    await screenB.queue(SENT, { pending, cleared: [] });
    await screenB.queue(LATE, { pending, cleared: [] });
    expect(screen.getByText("inFlight:station-ab12:c1")).toBeTruthy();

    await screenB.queue(LATE + 1, { pending, cleared });
    expect(screen.getByText("inFlight:")).toBeTruthy();
    await screenB.queue(LATE + 2, { pending, cleared: [] });
    expect(screen.getByText("inFlight:")).toBeTruthy();
  });

  it("goes from the screen whose own command had no answer", async () => {
    const sender = mount();
    await sender.queue(SENT, { cleared: [] });
    sender.transport.holdCommands();
    fireEvent.click(screen.getByText("rcs"));
    const [{ requestId }] = sender.transport.sentCommands;
    const pending = [pendingEntry(requestId, SENT)];
    await sender.queue(SENT + 1, { pending, cleared: [] });
    await sender.queue(LATE, { pending, cleared: [] });
    expect(screen.getByText(`inFlight:${requestId}`)).toBeTruthy();

    const cleared = [{ id: "", clientRequestId: requestId }];
    await sender.queue(LATE + 1, { pending, cleared });
    expect(screen.getByText("inFlight:")).toBeTruthy();
    expect(sender.dismissals()).toEqual([]);
  });

  it("names a group's member by the member's own id", async () => {
    const screenB = mount();
    const pending = [
      {
        ...pendingEntry("station-ab12:g1", SENT),
        command: "system.uplink.group",
        members: ["station-ab12:g1", "station-ab12:g2"],
        memberCommands: ["vessel.control.setGear", COMMAND],
      },
    ];
    await screenB.queue(SENT, { pending, cleared: [] });
    await screenB.queue(LATE, { pending, cleared: [] });
    act(() => dismissRef?.("station-ab12:g1"));
    await flush();
    expect(screenB.dismissals().map((c) => c.args)).toEqual([
      { command: COMMAND, clientRequestId: "station-ab12:g2", id: "" },
    ]);
  });
});
